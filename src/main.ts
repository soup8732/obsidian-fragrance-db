import {
	App,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	TFolder,
	requestUrl,
} from "obsidian";
import {
	type Fragrance,
	buildFragranceNote,
	clip,
	formatFileName,
	isRecord,
	normalizeFragrance,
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
const MAX_INDEX_ENTRIES = 100_000;
const MAX_PASTE_CHARS = 8_000_000;

interface Usage {
	plan: string;
	requestsMade: number;
	requestsRemaining: number;
	reset: string;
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
		return response.json;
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

function buildTrigrams(value: string): Set<string> {
	const out = new Set<string>();
	const text = value.toLowerCase().replace(/[^a-z0-9 ]/g, " ");
	for (let i = 0; i < text.length - 2; i++) out.add(text.slice(i, i + 3));
	return out;
}

function trigramScore(query: string, target: string): number {
	const queryGrams = buildTrigrams(query);
	const targetGrams = buildTrigrams(target);
	if (!queryGrams.size || !targetGrams.size) return 0;
	let hits = 0;
	for (const gram of queryGrams) if (targetGrams.has(gram)) hits++;
	return hits / queryGrams.size;
}

function localSearch(index: Fragrance[], query: string, limit = 12): Fragrance[] {
	const q = query.toLowerCase().trim();
	if (q.length < 2) return [];
	return index
		.map((entry) => {
			const combined = `${entry.name} ${entry.brand}`.toLowerCase();
			const exact = combined.includes(q) ? 1 : 0;
			return { entry, score: exact + trigramScore(q, combined) };
		})
		.filter((item) => item.score > 0.1)
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((item) => item.entry);
}

function parseIndex(raw: string): Fragrance[] {
	if (raw.length > MAX_PASTE_CHARS) throw new Error("That JSON is larger than 8 MB. Put the file in your vault and enter its path instead.");
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error("That isn't valid JSON.");
	}
	if (!Array.isArray(parsed)) throw new Error("Expected a JSON array of fragrances.");
	const index: Fragrance[] = [];
	for (const item of parsed) {
		const frag = normalizeFragrance(item);
		if (frag) index.push(frag);
		if (index.length >= MAX_INDEX_ENTRIES) break;
	}
	if (!index.length) throw new Error("No fragrances with a name and brand were found.");
	return index;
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
		contentEl.addClass("fragrance-db-modal");
		contentEl.addClass("fragrance-db-search-modal");

		const mode = this.plugin.settings.searchMode;
		const hasIndex = this.plugin.localIndex.length > 0 && mode !== "api";
		const usesApi = mode !== "local";

		contentEl.createEl("h3", { text: "Search fragrances", cls: "fragrance-db-title" });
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

		const button = row.createEl("button", { text: hasIndex ? "Search" : "Search API", cls: "mod-cta" });
		if (usesApi && !hasIndex && !this.plugin.settings.apiKey) button.disabled = true;

		const status = contentEl.createEl("p", { cls: "fragrance-db-status" });
		const list = contentEl.createDiv({ cls: "fragrance-db-results" });

		const render = () => {
			list.empty();
			this.resultEls = [];
			this.selectedIndex = -1;
			for (let i = 0; i < this.results.length; i++) {
				const item = this.results[i];
				if (!item) continue;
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
				info.createEl("span", { text: item.name, cls: "fragrance-db-result-name" });
				info.createEl("span", {
					text: [item.brand, item.year, item.oilType, item.gender].filter(Boolean).join(" · "),
					cls: "fragrance-db-result-meta",
				});
				const accords = item.accords.slice(0, 4).join(", ");
				if (accords) info.createEl("span", { text: accords, cls: "fragrance-db-result-accords" });
				if (!item.complete && usesApi && this.plugin.settings.apiKey) {
					rowEl.createEl("span", {
						text: "Fetches details",
						cls: "fragrance-db-badge",
						attr: { title: "Creating the note will request this fragrance from Fragella" },
					});
				}
				rowEl.addEventListener("mouseenter", () => this.select(i));
				rowEl.addEventListener("click", () => {
					this.close();
					this.onChoose(item);
				});
				this.resultEls.push(rowEl);
			}
		};

		const runLocal = () => {
			const query = input.value.trim();
			if (query.length < 2) {
				list.empty();
				status.setText("");
				this.results = [];
				return;
			}
			this.results = localSearch(this.plugin.localIndex, query, 12);
			status.setText(this.results.length ? `${this.results.length} results` : "No results.");
			render();
		};

		const runApi = async () => {
			const query = input.value.trim();
			if (query.length < 2) {
				status.setText("Type at least 2 characters.");
				return;
			}
			if (!this.plugin.settings.apiKey) {
				status.setText("Add an API key in Fragrance DB settings.");
				return;
			}
			button.disabled = true;
			button.setText("Searching");
			list.empty();
			this.results = [];
			try {
				this.results = await this.plugin.api.search(query, 12);
				status.setText(this.results.length ? `${this.results.length} results` : "No results.");
				render();
			} catch (error) {
				status.setText(error instanceof Error ? error.message : "Search failed.");
			} finally {
				button.disabled = false;
				button.setText("Search API");
			}
		};

		if (hasIndex) input.addEventListener("input", runLocal);
		button.addEventListener("click", () => {
			if (hasIndex) runLocal();
			else void runApi();
		});
		input.addEventListener("keydown", (event) => {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				this.move(1);
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				this.move(-1);
			} else if (event.key === "Enter") {
				const selected = this.selectedIndex >= 0 ? this.results[this.selectedIndex] : undefined;
				if (selected) {
					event.preventDefault();
					this.close();
					this.onChoose(selected);
				} else if (!hasIndex) {
					void runApi();
				} else if (this.results[0]) {
					this.close();
					this.onChoose(this.results[0]);
				}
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
		contentEl.addClass("fragrance-db-modal");
		contentEl.addClass("fragrance-db-index-modal");
		contentEl.createEl("h3", { text: "Build local search index", cls: "fragrance-db-title" });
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
		textarea.placeholder = '[{"Name":"Dior Sauvage","Brand":"Christian Dior","Year":"2015"}]';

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
			const raw = sourcePath.trim() ? await this.readVaultJson(sourcePath) : pasted.trim();
			if (!raw) {
				status.setText("Paste JSON or enter a vault path to an existing JSON file.");
				return;
			}
			const index = parseIndex(raw);
			const path = vaultRelativePath(fileName.trim() || "fragrance-index.json");
			if (!path || !path.toLowerCase().endsWith(".json")) {
				status.setText("Save the index as a .json path inside the vault, without .. segments.");
				return;
			}
			const content = JSON.stringify(index);
			const existing = this.plugin.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFile) await this.plugin.app.vault.modify(existing, content);
			else if (existing) throw new Error("That path is already a folder.");
			else {
				const slash = path.lastIndexOf("/");
				if (slash > 0) await ensureFolder(this.app, path.slice(0, slash));
				await this.plugin.app.vault.create(path, content);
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
		const path = vaultRelativePath(input);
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

	async onload() {
		await this.loadSettings();
		this.api = new FragellaAPI(this.settings.apiKey);
		await this.loadLocalIndex();

		this.addRibbonIcon("search", "Search fragrances", () => this.openSearchModal());
		this.addCommand({ id: "search-fragrance", name: "Search fragrance", callback: () => this.openSearchModal() });
		this.addCommand({ id: "build-index", name: "Build local search index", callback: () => new IndexBuilderModal(this.app, this).open() });
		this.addCommand({
			id: "check-usage",
			name: "Check Fragella API usage",
			callback: () => void this.showUsage(),
		});
		this.addSettingTab(new FragranceDBSettingTab(this.app, this));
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

	async loadLocalIndex() {
		this.localIndex = [];
		const configured = this.settings.localIndexPath.trim();
		if (!configured) return;
		const path = vaultRelativePath(configured);
		if (!path || !path.toLowerCase().endsWith(".json")) {
			new Notice("Fragrance DB: the index path must be a .json file inside the vault.");
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		if (file.stat.size > MAX_INDEX_BYTES) {
			new Notice("Fragrance DB: the index is larger than 20 MB and was not loaded.");
			return;
		}
		try {
			const parsed: unknown = JSON.parse(await this.app.vault.read(file));
			if (!Array.isArray(parsed)) throw new Error("not an array");
			const next: Fragrance[] = [];
			for (const item of parsed) {
				const frag = normalizeFragrance(item);
				if (frag) next.push(frag);
				if (next.length >= MAX_INDEX_ENTRIES) break;
			}
			this.localIndex = next;
		} catch {
			new Notice("Fragrance DB: couldn't read the local index.");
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
				await this.createNote(exact ?? matches[0] ?? result);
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
		const templatePath = vaultRelativePath(this.settings.templatePath);
		if (this.settings.templatePath.trim()) {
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

		const folder = vaultRelativePath(this.settings.outputFolder) ?? DEFAULT_SETTINGS.outputFolder;
		const fileName = formatFileName(this.settings.fileNameFormat, frag);
		const filePath = `${folder}/${fileName}.md`;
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
		containerEl.createEl("h2", { text: "Fragrance DB" });
		containerEl.createEl("h3", { text: "Search" });

		new Setting(containerEl)
			.setName("Search mode")
			.setDesc("Local search reads the index in your vault. API search sends the query to Fragella. Local, then API uses the index to search and Fragella only when a note needs full details.")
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
			.setDesc("Vault path of the JSON index. Use Build local search index to create one.")
			.addText((text) => text
				.setPlaceholder("fragrance-index.json")
				.setValue(this.plugin.settings.localIndexPath)
				.onChange(async (value) => {
					this.plugin.settings.localIndexPath = value.trim();
					await this.plugin.saveSettings();
				}))
			.addButton((button) => button.setButtonText("Reload").onClick(async () => {
				await this.plugin.loadLocalIndex();
				new Notice(this.plugin.localIndex.length
					? `Loaded ${this.plugin.localIndex.length.toLocaleString()} fragrances.`
					: "Index file was not found.");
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

		containerEl.createEl("h3", { text: "Fragella API" });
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

		containerEl.createEl("h3", { text: "Output" });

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
			.setDesc("Optional vault path to a Markdown template. Put each token inside quotes in frontmatter. Tokens: {{name}} {{brand}} {{year}} {{oil_type}} {{gender}} {{country}} {{price}} {{price_value}} {{longevity}} {{sillage}} {{rating}} {{popularity}} {{confidence}} {{accords}} {{top_notes}} {{middle_notes}} {{base_notes}} {{all_notes}} {{best_season}} {{best_occasion}} {{season_ranking}} {{occasion_ranking}} {{image}} {{purchase_url}}.")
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
