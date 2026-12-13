import {
	App,
	Modal,
	Notice,
	TFile,
	debounce,
} from "obsidian";
import {
	type Fragrance,
	localSearch,
	parseIndex,
	serializeIndex,
} from "./format";
import { MAX_INDEX_BYTES, ensureFolder, safePath } from "./settings";
import type FragranceDBPlugin from "./main";

export class FragranceSearchModal extends Modal {
	private results: Fragrance[] = [];
	private resultEls: HTMLElement[] = [];
	private selectedIndex = -1;
	private debouncedLocal: ((() => void) & { cancel: () => void }) | null = null;
	private closed = false;
	private searchGen = 0;
	private lastQuery = "";
	private showingApiResults = false;

	constructor(
		app: App,
		private plugin: FragranceDBPlugin,
		private onChoose: (result: Fragrance) => void,
	) {
		super(app);
	}

	onOpen() {
		this.closed = false;
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass("fragrance-db-search-modal");
		contentEl.addClass("fragrance-db-modal");
		this.titleEl.setText("Search fragrances");

		const mode = this.plugin.settings.searchMode;
		const hasIndex = this.plugin.localIndex.length > 0 && mode !== "api";
		const canApi = mode !== "local" && this.plugin.hasApiKey();
		const loadImages = this.plugin.shouldLoadRemoteImages();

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
		const list = contentEl.createDiv({ cls: "fragrance-db-results", attr: { role: "listbox", "aria-label": "Search results" } });

		const choose = (item: Fragrance) => {
			this.close();
			this.onChoose(item);
		};

		const clearResults = () => {
			list.empty();
			this.results = [];
			this.resultEls = [];
			this.selectedIndex = -1;
		};

		const render = () => {
			list.empty();
			this.resultEls = [];
			this.selectedIndex = -1;
			this.results.forEach((item, i) => {
				const rowEl = list.createDiv({
					cls: "fragrance-db-result",
					attr: { role: "option", "aria-selected": "false" },
				});
				if (loadImages && item.imageUrl) {
					const img = rowEl.createEl("img", {
						cls: "fragrance-db-thumb",
						attr: { src: item.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer" },
					});
					img.addEventListener("error", () => {
						if (this.closed) return;
						const fallback = rowEl.createDiv({ cls: "fragrance-db-thumb fragrance-db-thumb-empty", attr: { "aria-hidden": "true" } });
						img.replaceWith(fallback);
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
				rowEl.addEventListener("mouseenter", () => this.select(i, false));
				rowEl.addEventListener("click", () => choose(item));
				this.resultEls.push(rowEl);
			});
			if (this.resultEls.length > 0) this.select(0, false);
		};

		const runLocal = () => {
			if (this.closed) return;
			this.searchGen++;
			this.showingApiResults = false;
			const query = input.value.trim();
			this.lastQuery = query;
			if (query.length < 2) {
				clearResults();
				status.setText("");
				return;
			}
			this.results = localSearch(this.plugin.localIndex, this.plugin.searchKeys, query, 12);
			if (this.results.length) status.setText(`${this.results.length} results`);
			else status.setText(canApi ? "No local results. Press Enter or select Search Fragella to search online." : "No results.");
			render();
		};
		const debouncedLocal = debounce(runLocal, 150, true);
		this.debouncedLocal = debouncedLocal;

		let apiBusy = false;
		const runApi = async () => {
			debouncedLocal.cancel();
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
			const gen = ++this.searchGen;
			const apiTrigger = apiButton ?? button;
			apiTrigger.disabled = true;
			apiTrigger.setText("Searching");
			clearResults();
			status.setText("Searching Fragella...");
			try {
				const found = await this.plugin.api.search(query, 12);
				if (this.closed || gen !== this.searchGen) return;
				this.results = found;
				this.showingApiResults = true;
				this.lastQuery = query;
				status.setText(this.results.length ? `${this.results.length} results from Fragella` : "No results.");
				render();
			} catch (error) {
				if (this.closed || gen !== this.searchGen) return;
				status.setText(error instanceof Error ? error.message : "Search failed.");
			} finally {
				apiBusy = false;
				if (!this.closed) {
					apiTrigger.disabled = false;
					apiTrigger.setText("Search Fragella");
				}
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
				const query = input.value.trim();
				if (hasIndex && query !== this.lastQuery) {
					debouncedLocal.cancel();
					runLocal();
				}
				const selected = this.selectedIndex >= 0 ? this.results[this.selectedIndex] : undefined;
				if (selected && query === this.lastQuery) {
					choose(selected);
					return;
				}
				if (!hasIndex) {
					void runApi();
					return;
				}
				const first = this.results[0];
				if (first) choose(first);
				else if (canApi && !this.showingApiResults) void runApi();
			}
		});
		input.focus();
	}

	private select(index: number, scroll = true) {
		this.resultEls.forEach((el) => {
			el.removeClass("is-selected");
			el.setAttr("aria-selected", "false");
		});
		this.selectedIndex = index;
		const active = this.resultEls[index];
		if (!active) return;
		active.addClass("is-selected");
		active.setAttr("aria-selected", "true");
		if (scroll) active.scrollIntoView({ block: "nearest" });
	}

	private move(direction: number) {
		if (!this.resultEls.length) return;
		const next = this.selectedIndex < 0 ? 0 : this.selectedIndex + direction;
		this.select(Math.max(0, Math.min(this.resultEls.length - 1, next)));
	}

	onClose() {
		this.closed = true;
		this.searchGen++;
		this.debouncedLocal?.cancel();
		this.debouncedLocal = null;
		this.contentEl.empty();
	}
}

export class IndexBuilderModal extends Modal {
	private closed = false;

	constructor(
		app: App,
		private plugin: FragranceDBPlugin,
		private onBuilt?: () => void,
	) {
		super(app);
	}

	onOpen() {
		this.closed = false;
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass("fragrance-db-index-modal");
		contentEl.addClass("fragrance-db-modal");
		this.titleEl.setText("Build local search index");
		contentEl.createEl("p", {
			cls: "fragrance-db-hint",
			text: "Import a JSON array of fragrances. Kaggle Fragrantica, Kaggle Parfumo (converted from CSV to JSON), and Fragella responses are recognized. The index is saved inside your vault and searched on this device.",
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

		const textarea = contentEl.createEl("textarea", {
			cls: "fragrance-db-textarea",
			attr: { "aria-label": "Fragrance JSON array" },
		});
		textarea.placeholder = '[{"Name":"Sauvage","Brand":"Dior","Year":"2015"}]';

		const sourceRow = contentEl.createDiv({ cls: "fragrance-db-row" });
		const sourceId = "fragrance-db-source-path";
		sourceRow.createEl("label", { text: "Or vault file", cls: "fragrance-db-label", attr: { for: sourceId } });
		const sourceInput = sourceRow.createEl("input", {
			type: "text",
			cls: "fragrance-db-input",
			attr: { id: sourceId },
		});
		sourceInput.placeholder = "imports/fragrances.json";

		const nameRow = contentEl.createDiv({ cls: "fragrance-db-row" });
		const nameId = "fragrance-db-output-path";
		nameRow.createEl("label", { text: "Save as", cls: "fragrance-db-label", attr: { for: nameId } });
		const nameInput = nameRow.createEl("input", {
			type: "text",
			cls: "fragrance-db-input",
			value: this.plugin.settings.localIndexPath || "fragrance-index.json",
			attr: { id: nameId },
		});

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
			if (this.closed) return;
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
			const content = serializeIndex(index);
			if (new TextEncoder().encode(content).byteLength > MAX_INDEX_BYTES) {
				status.setText("The resulting index is larger than 20 MB. Import fewer rows.");
				return;
			}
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
			this.plugin.setLocalIndex(index);
			this.onBuilt?.();
			if (!this.closed) status.setText(`Indexed ${index.length.toLocaleString()} fragrances in ${path}.`);
			new Notice(`Fragrance DB indexed ${index.length.toLocaleString()} fragrances.`);
		} catch (error) {
			if (!this.closed) status.setText(error instanceof Error ? error.message : "Couldn't build the index.");
		} finally {
			if (!this.closed) {
				build.disabled = false;
				build.setText("Build index");
			}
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
		this.closed = true;
		this.contentEl.empty();
	}
}
