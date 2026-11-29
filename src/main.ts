import {
	App,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	TFolder,
	debounce,
	normalizePath,
	requestUrl,
} from "obsidian";
import {
	type Fragrance,
	buildFragranceNote,
	buildSearchKeys,
	clip,
	formatFileName,
	isRecord,
	localSearch,
	mergeFragrance,
	normalizeFragrance,
	normalizeIndex,
	parseIndex,
	vaultRelativePath,
} from "./format";

interface FragranceDBSettings {
	apiKey: string;
	outputFolder: string;
	templatePath: string;
	fileNameFormat: string;
	openAfterCreate: boolean;
	localIndexPath: string;
	searchMode: "local" | "api" | "local-then-api";
}

const DEFAULT_SETTINGS: FragranceDBSettings = {
	apiKey: "",
	outputFolder: "Fragrances",
	templatePath: "",
	fileNameFormat: "{{brand}} - {{name}}",
	openAfterCreate: true,
	localIndexPath: "",
	searchMode: "local-then-api",
};

const API_ORIGIN = "https://api.fragella.com";
const MAX_INDEX_BYTES = 20 * 1024 * 1024;

type IndexStatus = "none" | "loaded" | "missing" | "bad-path" | "too-large" | "invalid";

const INDEX_STATUS_TEXT: Record<IndexStatus, string> = {
	none: "No index file is configured.",
	loaded: "Index loaded.",
	missing: "Index file was not found.",
	"bad-path": "The index path must be a .json file inside the vault.",
	"too-large": "The index is larger than 20 MB and was not loaded.",
	invalid: "Couldn't read the index. Check that it is a JSON array of fragrances.",
};

interface Usage {
	plan: string;
	requestsMade: number;
	requestsRemaining: number;
	reset: string;
}

/** Validate a user path (no absolute or parent segments), then normalize it for Obsidian. */
function safePath(input: string): string | null {
	const relative = vaultRelativePath(input);
	return relative ? normalizePath(relative) : null;
}

class FragellaAPI {
	constructor(private apiKey: string) {}

	private async get(path: string): Promise<unknown> {
		const response = await requestUrl({
			url: `${API_ORIGIN}${path}`,
			method: "GET",
			headers: { "x-api-key": this.apiKey },
			throw: false,
		});
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`Fragella request failed (${response.status})`);
		}
		return response.json as unknown;
	}

	async search(query: string, limit = 12): Promise<Fragrance[]> {
		const q = clip(query, 120);
		if (q.length < 2) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const body = await this.get(`/api/v1/fragrances?search=${encodeURIComponent(q)}&limit=${bounded}`);
		if (!Array.isArray(body)) throw new Error("Fragella returned an unexpected response.");
		return body.map((item) => normalizeFragrance(item)).filter((item): item is Fragrance => item !== null);
	}

	async checkUsage(): Promise<Usage> {
		const body = await this.get("/api/v1/usage");
		if (!isRecord(body)) throw new Error("Fragella returned an unexpected response.");
		const usage = isRecord(body.usage) ? body.usage : {};
		const billing = isRecord(body.billing_period) ? body.billing_period : {};
		const reset = typeof billing.end === "string" ? new Date(billing.end).toLocaleDateString() : "unknown";
		return {
			plan: clip(typeof body.plan === "string" ? body.plan : "unknown", 40) || "unknown",
			requestsMade: typeof usage.requests_made === "number" ? usage.requests_made : 0,
			requestsRemaining: typeof usage.requests_remaining === "number" ? usage.requests_remaining : 0,
			reset: clip(reset, 40) || "unknown",
		};
	}
}

async function ensureFolder(app: App, folder: string): Promise<void> {
	const parts = folder.split("/");
	let current = "";
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (existing instanceof TFolder) continue;
		if (existing) throw new Error(`"${current}" exists and is not a folder.`);
		await app.vault.createFolder(current);
	}
}

class FragranceSearchModal extends Modal {
	private results: Fragrance[] = [];
	private resultEls: HTMLElement[] = [];
	private selectedIndex = -1;

	constructor(
		app: App,
		private plugin: FragranceDBPlugin,
		private onChoose: (result: Fragrance) => void,
	) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass("fragrance-db-search-modal");
		contentEl.addClass("fragrance-db-modal");
		this.titleEl.setText("Search fragrances");

		const mode = this.plugin.settings.searchMode;
		const hasIndex = this.plugin.localIndex.length > 0 && mode !== "api";
		const canApi = mode !== "local" && this.plugin.settings.apiKey.length > 0;

		contentEl.createEl("p", {
			cls: "fragrance-db-hint",
			text: hasIndex
				? `Local index: ${this.plugin.localIndex.length.toLocaleString()} fragrances. Search stays on this device.`
				: "API search sends each query to Fragella. Load a local index to search without using the API.",
		});

		const row = contentEl.createDiv({ cls: "fragrance-db-row" });
		const input = row.createEl("input", {
			cls: "fragrance-db-input",
			type: "text",
			attr: { "aria-label": "Fragrance search" },
		});
		input.placeholder = hasIndex ? "Type to search" : "Enter a query, then press Enter";

		const button = row.createEl("button", { text: hasIndex ? "Search" : "Search Fragella", cls: "mod-cta" });
		if (!hasIndex && !canApi) button.disabled = true;
		const apiButton = hasIndex && canApi
			? row.createEl("button", { text: "Search Fragella", attr: { title: "Send this query to the Fragella API" } })
			: null;

		const status = contentEl.createEl("p", { cls: "fragrance-db-status" });
		const list = contentEl.createDiv({ cls: "fragrance-db-results" });

		const choose = (item: Fragrance) => {
			this.close();
			this.onChoose(item);
		};

		const render = () => {
			list.empty();
			this.resultEls = [];
			this.selectedIndex = -1;
			this.results.forEach((item, i) => {
				const rowEl = list.createDiv({ cls: "fragrance-db-result" });
				if (item.imageUrl) {
					rowEl.createEl("img", {
						cls: "fragrance-db-thumb",
						attr: { src: item.imageUrl, alt: "", referrerpolicy: "no-referrer" },
					});
				} else {
					rowEl.createDiv({ cls: "fragrance-db-thumb fragrance-db-thumb-empty", attr: { "aria-hidden": "true" } });
				}
				const info = rowEl.createDiv({ cls: "fragrance-db-result-info" });
				info.createSpan({ text: item.name, cls: "fragrance-db-result-name" });
				info.createSpan({
					text: [item.brand, item.year, item.oilType, item.gender].filter(Boolean).join(" · "),
					cls: "fragrance-db-result-meta",
				});
				const accords = item.accords.slice(0, 4).join(", ");
				if (accords) info.createSpan({ text: accords, cls: "fragrance-db-result-accords" });
				if (!item.complete && canApi) {
					rowEl.createSpan({
						text: "Fetches details",
						cls: "fragrance-db-badge",
						attr: { title: "Creating the note will request this fragrance from Fragella" },
					});
				}
				rowEl.addEventListener("mouseenter", () => this.select(i));
				rowEl.addEventListener("click", () => choose(item));
				this.resultEls.push(rowEl);
			});
		};

		const runLocal = () => {
			const query = input.value.trim();
			if (query.length < 2) {
				list.empty();
				status.setText("");
				this.results = [];
				this.resultEls = [];
				return;
			}
			this.results = localSearch(this.plugin.localIndex, this.plugin.searchKeys, query, 12);
			if (this.results.length) status.setText(`${this.results.length} results`);
			else status.setText(canApi ? "No local results. Press Enter or select Search Fragella to search online." : "No results.");
			render();
		};
		const debouncedLocal = debounce(runLocal, 150, true);

		let apiBusy = false;
		const runApi = async () => {
			const query = input.value.trim();
			if (query.length < 2) {
				status.setText("Type at least 2 characters.");
				return;
			}
			if (!canApi) {
				status.setText("Add an API key in Fragrance DB settings.");
				return;
			}
			if (apiBusy) return;
			apiBusy = true;
			const apiTrigger = apiButton ?? button;
			apiTrigger.disabled = true;
			apiTrigger.setText("Searching");
			list.empty();
			this.results = [];
			try {
				this.results = await this.plugin.api.search(query, 12);
				status.setText(this.results.length ? `${this.results.length} results from Fragella` : "No results.");
				render();
			} catch (error) {
				status.setText(error instanceof Error ? error.message : "Search failed.");
			} finally {
				apiBusy = false;
				apiTrigger.disabled = false;
				apiTrigger.setText("Search Fragella");
			}
		};

		if (hasIndex) input.addEventListener("input", () => debouncedLocal());
		button.addEventListener("click", () => {
			if (hasIndex) {
				debouncedLocal.cancel();
				runLocal();
			} else {
				void runApi();
			}
		});
		apiButton?.addEventListener("click", () => void runApi());
		input.addEventListener("keydown", (event) => {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				this.move(1);
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				this.move(-1);
			} else if (event.key === "Enter") {
				event.preventDefault();
				const selected = this.selectedIndex >= 0 ? this.results[this.selectedIndex] : undefined;
				if (selected) {
					choose(selected);
					return;
				}
				if (!hasIndex) {
					void runApi();
					return;
				}
				debouncedLocal.cancel();
				runLocal();
				const first = this.results[0];
				if (first) choose(first);
				else if (canApi) void runApi();
			}
		});
		input.focus();
	}

	private select(index: number) {
		this.resultEls.forEach((el) => el.removeClass("is-selected"));
		this.selectedIndex = index;
		this.resultEls[index]?.addClass("is-selected");
		this.resultEls[index]?.scrollIntoView({ block: "nearest" });
	}

	private move(direction: number) {
		if (!this.resultEls.length) return;
		const next = this.selectedIndex < 0 ? 0 : this.selectedIndex + direction;
		this.select(Math.max(0, Math.min(this.resultEls.length - 1, next)));
	}

	onClose() {
		this.contentEl.empty();
	}
}

class IndexBuilderModal extends Modal {
	constructor(app: App, private plugin: FragranceDBPlugin) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass("fragrance-db-index-modal");
		contentEl.addClass("fragrance-db-modal");
		this.titleEl.setText("Build local search index");
		contentEl.createEl("p", {
			cls: "fragrance-db-hint",
			text: "Import a JSON array of fragrances. Kaggle Fragrantica, Kaggle Parfumo, and Fragella responses are recognized. The index is saved inside your vault and searched on this device.",
		});

		const links = contentEl.createEl("p", { cls: "fragrance-db-links" });
		links.createEl("a", {
			text: "Kaggle Fragrantica",
			href: "https://www.kaggle.com/datasets/olgagmiufana1/fragrantica-com-fragrance-dataset",
			attr: { rel: "noopener noreferrer", target: "_blank" },
		});
		links.createSpan({ text: " · " });
		links.createEl("a", {
			text: "Kaggle Parfumo",
			href: "https://www.kaggle.com/datasets/olgagmiufana1/parfumo-fragrance-dataset",
			attr: { rel: "noopener noreferrer", target: "_blank" },
		});

		const textarea = contentEl.createEl("textarea", { cls: "fragrance-db-textarea" });
		textarea.placeholder = '[{"Name":"Sauvage","Brand":"Dior","Year":"2015"}]';

		const sourceRow = contentEl.createDiv({ cls: "fragrance-db-row" });
		sourceRow.createEl("label", { text: "Or vault file", cls: "fragrance-db-label" });
		const sourceInput = sourceRow.createEl("input", { type: "text", cls: "fragrance-db-input" });
		sourceInput.placeholder = "imports/fragrances.json";

		const nameRow = contentEl.createDiv({ cls: "fragrance-db-row" });
		nameRow.createEl("label", { text: "Save as", cls: "fragrance-db-label" });
		const nameInput = nameRow.createEl("input", { type: "text", cls: "fragrance-db-input", value: "fragrance-index.json" });

		const status = contentEl.createEl("p", { cls: "fragrance-db-status" });
		const actions = contentEl.createDiv({ cls: "fragrance-db-actions" });
		const cancel = actions.createEl("button", { text: "Cancel" });
		const build = actions.createEl("button", { text: "Build index", cls: "mod-cta" });
		cancel.addEventListener("click", () => this.close());
		build.addEventListener("click", () => {
			void this.build(textarea.value, sourceInput.value, nameInput.value, status, build);
		});
	}

	private async build(pasted: string, sourcePath: string, fileName: string, status: HTMLElement, build: HTMLButtonElement) {
		build.disabled = true;
		build.setText("Processing");
		try {
			const fromVault = sourcePath.trim().length > 0;
			const raw = fromVault ? await this.readVaultJson(sourcePath) : pasted.trim();
			if (!raw) {
				status.setText("Paste JSON or enter a vault path to an existing JSON file.");
				return;
			}
			const index = parseIndex(raw, { pasted: !fromVault });
			const path = safePath(fileName.trim() || "fragrance-index.json");
			if (!path || !path.toLowerCase().endsWith(".json")) {
				status.setText("Save the index as a .json path inside the vault, without .. segments.");
				return;
			}
			const content = JSON.stringify(index);
			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFile) await this.app.vault.process(existing, () => content);
			else if (existing) throw new Error("That path is already a folder.");
			else {
				const slash = path.lastIndexOf("/");
				if (slash > 0) await ensureFolder(this.app, path.slice(0, slash));
				await this.app.vault.create(path, content);
			}
			this.plugin.settings.localIndexPath = path;
			await this.plugin.saveSettings();
			await this.plugin.loadLocalIndex();
			status.setText(`Indexed ${index.length.toLocaleString()} fragrances in ${path}.`);
			new Notice(`Fragrance DB indexed ${index.length.toLocaleString()} fragrances.`);
		} catch (error) {
			status.setText(error instanceof Error ? error.message : "Couldn't build the index.");
		} finally {
			build.disabled = false;
			build.setText("Build index");
		}
	}

	private async readVaultJson(input: string): Promise<string> {
		const path = safePath(input);
		if (!path || !path.toLowerCase().endsWith(".json")) {
			throw new Error("The source path must be a .json file inside the vault.");
		}
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new Error("That vault file was not found.");
		if (file.stat.size > MAX_INDEX_BYTES) throw new Error("That file is larger than 20 MB.");
		return this.app.vault.read(file);
	}

	onClose() {
		this.contentEl.empty();
	}
}

export default class FragranceDBPlugin extends Plugin {
	settings: FragranceDBSettings = { ...DEFAULT_SETTINGS };
	api: FragellaAPI = new FragellaAPI("");
	localIndex: Fragrance[] = [];
	searchKeys: string[] = [];

	async onload() {
		await this.loadSettings();
		this.api = new FragellaAPI(this.settings.apiKey);

		this.addRibbonIcon("search", "Search fragrances", () => this.openSearchModal());
		this.addCommand({ id: "search-fragrance", name: "Search fragrance", callback: () => this.openSearchModal() });
		this.addCommand({ id: "build-index", name: "Build local search index", callback: () => new IndexBuilderModal(this.app, this).open() });
		this.addCommand({
			id: "check-usage",
			name: "Check Fragella API usage",
			callback: () => void this.showUsage(),
		});
		this.addSettingTab(new FragranceDBSettingTab(this.app, this));

		// Parsing a large index is deferred until the vault and workspace are ready.
		this.app.workspace.onLayoutReady(() => {
			void this.loadLocalIndex().then((status) => {
				if (status !== "loaded" && status !== "none" && status !== "missing") {
					new Notice(`Fragrance DB: ${INDEX_STATUS_TEXT[status]}`);
				}
			});
		});
	}

	async loadSettings() {
		const data: unknown = await this.loadData();
		const stored = isRecord(data) ? data : {};
		const mode = stored.searchMode;
		this.settings = {
			apiKey: clip(typeof stored.apiKey === "string" ? stored.apiKey : "", 256).replace(/\s/g, ""),
			outputFolder: clip(typeof stored.outputFolder === "string" ? stored.outputFolder : "", 200) || DEFAULT_SETTINGS.outputFolder,
			templatePath: clip(typeof stored.templatePath === "string" ? stored.templatePath : "", 300),
			fileNameFormat: clip(typeof stored.fileNameFormat === "string" ? stored.fileNameFormat : "", 120) || DEFAULT_SETTINGS.fileNameFormat,
			openAfterCreate: stored.openAfterCreate !== false,
			localIndexPath: clip(typeof stored.localIndexPath === "string" ? stored.localIndexPath : "", 300),
			searchMode: mode === "local" || mode === "api" || mode === "local-then-api" ? mode : DEFAULT_SETTINGS.searchMode,
		};
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.api = new FragellaAPI(this.settings.apiKey);
	}

	async loadLocalIndex(): Promise<IndexStatus> {
		this.localIndex = [];
		this.searchKeys = [];
		const configured = this.settings.localIndexPath.trim();
		if (!configured) return "none";
		const path = safePath(configured);
		if (!path || !path.toLowerCase().endsWith(".json")) return "bad-path";
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return "missing";
		if (file.stat.size > MAX_INDEX_BYTES) return "too-large";
		try {
			const index = normalizeIndex(JSON.parse(await this.app.vault.read(file)));
			this.localIndex = index;
			this.searchKeys = buildSearchKeys(index);
			return index.length ? "loaded" : "invalid";
		} catch {
			return "invalid";
		}
	}

	openSearchModal() {
		const mode = this.settings.searchMode;
		const canLocal = this.localIndex.length > 0 && mode !== "api";
		const canApi = mode !== "local" && this.settings.apiKey.length > 0;
		if (!canLocal && !canApi) {
			new Notice("Fragrance DB needs a local index or a Fragella API key. Open settings to add one.");
			return;
		}
		new FragranceSearchModal(this.app, this, (result) => void this.handleResult(result)).open();
	}

	async showUsage() {
		if (!this.settings.apiKey) {
			new Notice("Add a Fragella API key in settings first.");
			return;
		}
		try {
			const usage = await this.api.checkUsage();
			new Notice(`Fragella ${usage.plan}: ${usage.requestsMade} used, ${usage.requestsRemaining} remaining, resets ${usage.reset}.`);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Couldn't check Fragella usage.");
		}
	}

	private async handleResult(result: Fragrance) {
		if (!result.complete && this.settings.apiKey && this.settings.searchMode !== "local") {
			const pending = new Notice(`Fetching ${result.name} from Fragella.`, 0);
			try {
				const matches = await this.api.search(`${result.brand} ${result.name}`, 5);
				pending.hide();
				const exact = matches.find((item) => item.name.toLowerCase() === result.name.toLowerCase() && item.brand.toLowerCase() === result.brand.toLowerCase());
				if (!exact) new Notice("Fragella had no exact match. Using local data.");
				await this.createNote(exact ? mergeFragrance(exact, result) : result);
			} catch (error) {
				pending.hide();
				new Notice(error instanceof Error ? `Using local data. ${error.message}` : "Using local data.");
				await this.createNote(result);
			}
			return;
		}
		await this.createNote(result);
	}

	private async createNote(frag: Fragrance) {
		let template: string | undefined;
		if (this.settings.templatePath.trim()) {
			const templatePath = safePath(this.settings.templatePath);
			if (!templatePath || !templatePath.toLowerCase().endsWith(".md")) {
				new Notice("Fragrance DB: the template path must be a .md file inside the vault.");
				return;
			}
			const templateFile = this.app.vault.getAbstractFileByPath(templatePath);
			if (templateFile instanceof TFile) template = await this.app.vault.read(templateFile);
			else {
				new Notice("Fragrance DB: template file was not found. The note was not created.");
				return;
			}
		}

		const folder = safePath(this.settings.outputFolder) ?? DEFAULT_SETTINGS.outputFolder;
		const fileName = formatFileName(this.settings.fileNameFormat, frag);
		const filePath = normalizePath(`${folder}/${fileName}.md`);
		try {
			await ensureFolder(this.app, folder);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Couldn't create the output folder.");
			return;
		}

		const existing = this.app.vault.getAbstractFileByPath(filePath);
		if (existing instanceof TFile) {
			new Notice(`Note already exists: ${fileName}`);
			if (this.settings.openAfterCreate) await this.app.workspace.getLeaf(false).openFile(existing);
			return;
		}
		const file = await this.app.vault.create(filePath, buildFragranceNote(frag, template));
		new Notice(`Created ${fileName}`);
		if (this.settings.openAfterCreate) await this.app.workspace.getLeaf(false).openFile(file);
	}
}

class FragranceDBSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: FragranceDBPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Search mode")
			.setDesc("Local search reads the index in your vault. API search sends the query to Fragella. Local, then API searches the index and uses Fragella when a note needs full details or nothing matches locally.")
			.addDropdown((dropdown) => dropdown
				.addOption("local-then-api", "Local, then API")
				.addOption("local", "Local only")
				.addOption("api", "API only")
				.setValue(this.plugin.settings.searchMode)
				.onChange(async (value) => {
					if (value !== "local" && value !== "api" && value !== "local-then-api") return;
					this.plugin.settings.searchMode = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("Local index file")
			.setDesc("Vault path of the JSON index. Use build local search index to create one.")
			.addText((text) => text
				.setPlaceholder("fragrance-index.json")
				.setValue(this.plugin.settings.localIndexPath)
				.onChange(async (value) => {
					this.plugin.settings.localIndexPath = value.trim();
					await this.plugin.saveSettings();
				}))
			.addButton((button) => button.setButtonText("Reload").onClick(async () => {
				const status = await this.plugin.loadLocalIndex();
				new Notice(status === "loaded"
					? `Loaded ${this.plugin.localIndex.length.toLocaleString()} fragrances.`
					: INDEX_STATUS_TEXT[status]);
				this.display();
			}));

		containerEl.createEl("p", {
			cls: "fragrance-db-setting-note",
			text: this.plugin.localIndex.length
				? `Index loaded: ${this.plugin.localIndex.length.toLocaleString()} fragrances.`
				: "No index loaded.",
		});

		new Setting(containerEl)
			.setName("Build local index")
			.setDesc("Import a JSON dataset so search does not call the API.")
			.addButton((button) => button.setButtonText("Open index builder").onClick(() => {
				new IndexBuilderModal(this.app, this.plugin).open();
			}));

		new Setting(containerEl).setName("Fragella API").setHeading();
		containerEl.createEl("p", {
			cls: "fragrance-db-setting-note",
			text: "Optional. The key is stored in this plugin's data.json on your device and is sent only to api.fragella.com.",
		});

		new Setting(containerEl)
			.setName("API key")
			.setDesc("From the Fragella developer dashboard. Leave blank to stay offline.")
			.addText((text) => {
				text.inputEl.type = "password";
				text.inputEl.autocomplete = "off";
				text.setPlaceholder("Fragella API key")
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value.trim().replace(/\s/g, "");
						await this.plugin.saveSettings();
					});
			})
			.addButton((button) => button.setButtonText("Check usage").onClick(() => void this.plugin.showUsage()));

		new Setting(containerEl).setName("Notes").setHeading();

		new Setting(containerEl)
			.setName("Output folder")
			.setDesc("Vault folder for new notes. Parent folders are created when missing.")
			.addText((text) => text
				.setPlaceholder("Fragrances")
				.setValue(this.plugin.settings.outputFolder)
				.onChange(async (value) => {
					this.plugin.settings.outputFolder = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("File name format")
			.setDesc("Tokens: {{brand}}, {{name}}, {{year}}.")
			.addText((text) => text
				.setPlaceholder("{{brand}} - {{name}}")
				.setValue(this.plugin.settings.fileNameFormat)
				.onChange(async (value) => {
					this.plugin.settings.fileNameFormat = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("Template file")
			.setDesc("Optional vault path to a Markdown template. In frontmatter, put text tokens inside quotes and use list tokens unquoted (accords: {{accords_list}}). Tokens: {{name}} {{brand}} {{year}} {{oil_type}} {{gender}} {{country}} {{price}} {{price_value}} {{longevity}} {{sillage}} {{rating}} {{popularity}} {{confidence}} {{accords}} {{top_notes}} {{middle_notes}} {{base_notes}} {{all_notes}} {{best_season}} {{best_occasion}} {{season_ranking}} {{occasion_ranking}} {{image}} {{purchase_url}}. List tokens: {{accords_list}} {{top_notes_list}} {{middle_notes_list}} {{base_notes_list}} {{all_notes_list}}.")
			.addText((text) => text
				.setPlaceholder("Templates/Fragrance Template.md")
				.setValue(this.plugin.settings.templatePath)
				.onChange(async (value) => {
					this.plugin.settings.templatePath = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("Open note after creating")
			.addToggle((toggle) => toggle
				.setValue(this.plugin.settings.openAfterCreate)
				.onChange(async (value) => {
					this.plugin.settings.openAfterCreate = value;
					await this.plugin.saveSettings();
				}));
	}
}
