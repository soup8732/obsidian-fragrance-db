import {
	App,
	Modal,
	Notice,
	TFile,
	debounce,
} from "obsidian";
import type { FragranceProvider } from "./api";
import {
	type Fragrance,
	type ProviderResult,
	localSearch,
	mergeFragrance,
	parseIndex,
	serializeIndex,
} from "./format";
import { MAX_INDEX_BYTES, ensureFolder, safePath } from "./settings";
import type FragranceDBPlugin from "./main";

function renderResultRow(
	list: HTMLElement,
	entry: ProviderResult,
	options: {
		loadImages: boolean;
		canFetchDetails: boolean;
		providerName: string;
		isClosed: () => boolean;
		onHover: () => void;
		onClick: () => void;
	},
): HTMLElement {
	const item = entry.fragrance;
	const rowEl = list.createDiv({
		cls: "fragrance-db-result",
		attr: { role: "option", "aria-selected": "false" },
	});
	if (options.loadImages && item.imageUrl) {
		const img = rowEl.createEl("img", {
			cls: "fragrance-db-thumb",
			attr: { src: item.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer" },
		});
		img.addEventListener("error", () => {
			if (options.isClosed()) return;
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
	if (accords) {
		info.createSpan({ text: accords, cls: "fragrance-db-result-accords" });
	} else if (item.allergens.length) {
		info.createSpan({ text: `Allergens: ${item.allergens.slice(0, 5).join(", ")}`, cls: "fragrance-db-result-accords" });
	}
	if (entry.similarityNote) {
		info.createSpan({ text: entry.similarityNote, cls: "fragrance-db-result-note" });
	}
	if (typeof entry.similarityScore === "number") {
		rowEl.createSpan({
			text: `${entry.similarityScore}% match`,
			cls: "fragrance-db-badge",
		});
	} else if (!item.complete && options.canFetchDetails) {
		rowEl.createSpan({
			text: "Fetches details",
			cls: "fragrance-db-badge",
			attr: { title: `Creating the note will request full details from ${options.providerName}` },
		});
	}
	rowEl.addEventListener("mouseenter", options.onHover);
	rowEl.addEventListener("click", options.onClick);
	return rowEl;
}

export class FragranceSearchModal extends Modal {
	private results: ProviderResult[] = [];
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
		private onChoose: (result: ProviderResult, provider?: FragranceProvider) => void,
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
		const provider = this.plugin.getActiveProvider();
		const hasIndex = this.plugin.localIndex.length > 0 && mode !== "api";
		const canApi = mode !== "local" && provider.isConfigured();
		const loadImages = this.plugin.shouldLoadRemoteImages();
		const canFetchDetails = canApi && typeof provider.fetchDetails === "function";

		contentEl.createEl("p", {
			cls: "fragrance-db-hint",
			text: hasIndex
				? `Local index: ${this.plugin.localIndex.length.toLocaleString()} fragrances. Search stays on this device.`
				: `Online search queries ${provider.name}. Load a local index to search offline.`,
		});

		const row = contentEl.createDiv({ cls: "fragrance-db-row" });
		const input = row.createEl("input", {
			cls: "fragrance-db-input",
			type: "text",
			attr: { "aria-label": "Fragrance search" },
		});
		input.placeholder = hasIndex ? "Type to search" : "Enter a query, then press Enter";

		const apiLabel = `Search ${provider.name}`;
		const button = row.createEl("button", { text: hasIndex ? "Search" : apiLabel, cls: "mod-cta" });
		if (!hasIndex && !canApi) button.disabled = true;
		const apiButton = hasIndex && canApi
			? row.createEl("button", { text: apiLabel, attr: { title: `Send this query to ${provider.name}` } })
			: null;

		const status = contentEl.createEl("p", { cls: "fragrance-db-status" });
		const list = contentEl.createDiv({ cls: "fragrance-db-results", attr: { role: "listbox", "aria-label": "Search results" } });

		const choose = (entry: ProviderResult) => {
			const fromProvider = this.showingApiResults ? provider : undefined;
			this.close();
			this.onChoose(entry, fromProvider);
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
			this.results.forEach((entry, i) => {
				const rowEl = renderResultRow(list, entry, {
					loadImages,
					canFetchDetails,
					providerName: provider.name,
					isClosed: () => this.closed,
					onHover: () => this.select(i, false),
					onClick: () => choose(entry),
				});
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
			this.results = localSearch(this.plugin.localIndex, this.plugin.searchKeys, query, 12)
				.map((fragrance) => ({ fragrance }));
			if (this.results.length) status.setText(`${this.results.length} results`);
			else status.setText(canApi ? `No local results. Press Enter or select ${apiLabel} to search online.` : "No results.");
			render();
		};
		const debouncedLocal = debounce(runLocal, 150, true);
		this.debouncedLocal = debouncedLocal;

		let apiBusy = false;
		const runApi = async () => {
			debouncedLocal.cancel();
			const query = input.value.trim();
			if (query.length < provider.minQueryLength) {
				status.setText(`Type at least ${provider.minQueryLength} characters for ${provider.name}.`);
				return;
			}
			if (!canApi) {
				status.setText(`Configure ${provider.name} in Fragrance DB settings.`);
				return;
			}
			if (apiBusy) return;
			apiBusy = true;
			const gen = ++this.searchGen;
			const apiTrigger = apiButton ?? button;
			apiTrigger.disabled = true;
			apiTrigger.setText("Searching");
			clearResults();
			status.setText(`Searching ${provider.name}...`);
			try {
				const found = await provider.search(query, 12);
				if (this.closed || gen !== this.searchGen) return;
				this.results = found;
				this.showingApiResults = true;
				this.lastQuery = query;
				status.setText(this.results.length ? `${this.results.length} results from ${provider.name}` : "No results.");
				render();
			} catch (error) {
				if (this.closed || gen !== this.searchGen) return;
				status.setText(error instanceof Error ? error.message : "Search failed.");
			} finally {
				apiBusy = false;
				if (!this.closed) {
					apiTrigger.disabled = false;
					apiTrigger.setText(apiLabel);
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

export class SimilarFragrancesModal extends Modal {
	private results: ProviderResult[] = [];
	private resultEls: HTMLElement[] = [];
	private selectedIndex = -1;
	private closed = false;
	private searchGen = 0;
	private lastQuery = "";

	constructor(
		app: App,
		private plugin: FragranceDBPlugin,
		private provider: FragranceProvider,
		private initialQuery: string,
		private onChoose: (result: ProviderResult, provider: FragranceProvider) => void,
	) {
		super(app);
	}

	onOpen() {
		this.closed = false;
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass("fragrance-db-search-modal");
		contentEl.addClass("fragrance-db-modal");
		this.titleEl.setText("Find similar fragrances");

		const loadImages = this.plugin.shouldLoadRemoteImages();
		const canFetchDetails = typeof this.provider.fetchDetails === "function";

		contentEl.createEl("p", {
			cls: "fragrance-db-hint",
			text: `Uses ${this.provider.name} to find similar scents and dupes. Press Enter or select Find similar to query.`,
		});

		const row = contentEl.createDiv({ cls: "fragrance-db-row" });
		const input = row.createEl("input", {
			cls: "fragrance-db-input",
			type: "text",
			value: this.initialQuery,
			attr: { "aria-label": "Fragrance name to match" },
		});
		input.placeholder = "e.g. Dior Sauvage or Creed Aventus";

		const button = row.createEl("button", { text: "Find similar", cls: "mod-cta" });
		const status = contentEl.createEl("p", { cls: "fragrance-db-status" });
		const list = contentEl.createDiv({ cls: "fragrance-db-results", attr: { role: "listbox", "aria-label": "Similar fragrances" } });

		const choose = (entry: ProviderResult) => {
			this.close();
			this.onChoose(entry, this.provider);
		};

		const render = () => {
			list.empty();
			this.resultEls = [];
			this.selectedIndex = -1;
			this.results.forEach((entry, i) => {
				const rowEl = renderResultRow(list, entry, {
					loadImages,
					canFetchDetails,
					providerName: this.provider.name,
					isClosed: () => this.closed,
					onHover: () => this.select(i, false),
					onClick: () => choose(entry),
				});
				this.resultEls.push(rowEl);
			});
			if (this.resultEls.length > 0) this.select(0, false);
		};

		let busy = false;
		const run = async () => {
			const query = input.value.trim();
			if (query.length < this.provider.minQueryLength) {
				status.setText(`Type at least ${this.provider.minQueryLength} characters.`);
				return;
			}
			if (!this.provider.similar) {
				status.setText(`${this.provider.name} does not support similarity search.`);
				return;
			}
			if (busy) return;
			busy = true;
			const gen = ++this.searchGen;
			button.disabled = true;
			button.setText("Searching");
			list.empty();
			this.results = [];
			this.resultEls = [];
			this.selectedIndex = -1;
			status.setText(`Searching ${this.provider.name}...`);
			try {
				const found = await this.provider.similar(query, 12);
				if (this.closed || gen !== this.searchGen) return;
				this.results = found;
				this.lastQuery = query;
				status.setText(this.results.length
					? `${this.results.length} similar fragrances from ${this.provider.name}`
					: "No similar fragrances found.");
				render();
			} catch (error) {
				if (this.closed || gen !== this.searchGen) return;
				status.setText(error instanceof Error ? error.message : "Similarity search failed.");
			} finally {
				busy = false;
				if (!this.closed) {
					button.disabled = false;
					button.setText("Find similar");
				}
			}
		};

		button.addEventListener("click", () => void run());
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
				const selected = this.selectedIndex >= 0 ? this.results[this.selectedIndex] : undefined;
				if (selected && query === this.lastQuery) {
					choose(selected);
					return;
				}
				void run();
			}
		});
		input.focus();
		input.select();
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
		this.contentEl.empty();
	}
}

export class BarcodeLookupModal extends Modal {
	private closed = false;
	private matched: Fragrance | null = null;

	constructor(
		app: App,
		private plugin: FragranceDBPlugin,
		private onChoose: (frag: Fragrance) => void,
	) {
		super(app);
	}

	onOpen() {
		this.closed = false;
		const { contentEl } = this;
		contentEl.empty();
		this.modalEl.addClass("fragrance-db-search-modal");
		contentEl.addClass("fragrance-db-modal");
		this.titleEl.setText("Lookup fragrance by barcode");

		contentEl.createEl("p", {
			cls: "fragrance-db-hint",
			text: "Queries Open Beauty Facts (free, no key) by EAN/UPC barcode for product metadata and allergens. Matching local index notes are merged automatically.",
		});

		const row = contentEl.createDiv({ cls: "fragrance-db-row" });
		const input = row.createEl("input", {
			cls: "fragrance-db-input",
			type: "text",
			attr: { "aria-label": "EAN or UPC barcode", inputmode: "numeric" },
		});
		input.placeholder = "e.g. 3348901321129";

		const lookupBtn = row.createEl("button", { text: "Lookup", cls: "mod-cta" });
		const status = contentEl.createEl("p", { cls: "fragrance-db-status" });
		const preview = contentEl.createDiv({ cls: "fragrance-db-results" });

		const loadImages = this.plugin.shouldLoadRemoteImages();

		const renderPreview = (frag: Fragrance, mergedLocal: boolean) => {
			preview.empty();
			const entry: ProviderResult = {
				fragrance: frag,
				similarityNote: mergedLocal ? "Merged note pyramid and accords from your local index" : undefined,
			};
			renderResultRow(preview, entry, {
				loadImages,
				canFetchDetails: false,
				providerName: "Open Beauty Facts",
				isClosed: () => this.closed,
				onHover: () => {},
				onClick: () => {
					this.close();
					this.onChoose(frag);
				},
			});
			const actions = preview.createDiv({ cls: "fragrance-db-actions" });
			const createBtn = actions.createEl("button", { text: "Create note", cls: "mod-cta" });
			createBtn.addEventListener("click", () => {
				this.close();
				this.onChoose(frag);
			});
		};

		let busy = false;
		const run = async () => {
			if (busy) return;
			busy = true;
			lookupBtn.disabled = true;
			lookupBtn.setText("Looking up");
			preview.empty();
			this.matched = null;
			status.setText("Querying Open Beauty Facts...");
			try {
				const found = await this.plugin.obfProvider.lookupBarcode(input.value);
				if (this.closed) return;
				if (!found) {
					status.setText("No cosmetic or fragrance product found for that barcode.");
					return;
				}
				const local = this.plugin.findLocalMatch(found);
				const merged = local ? mergeFragrance(found, local) : found;
				this.matched = merged;
				status.setText(local ? "Found on Open Beauty Facts and matched in local index." : "Found on Open Beauty Facts.");
				renderPreview(merged, Boolean(local));
			} catch (error) {
				if (this.closed) return;
				status.setText(error instanceof Error ? error.message : "Barcode lookup failed.");
			} finally {
				busy = false;
				if (!this.closed) {
					lookupBtn.disabled = false;
					lookupBtn.setText("Lookup");
				}
			}
		};

		lookupBtn.addEventListener("click", () => void run());
		input.addEventListener("keydown", (event) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			if (this.matched) {
				const chosen = this.matched;
				this.close();
				this.onChoose(chosen);
				return;
			}
			void run();
		});
		input.focus();
	}

	onClose() {
		this.closed = true;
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
			text: "Import a JSON array, JSONL, or CSV/pipe-delimited dataset. Kaggle Fragrantica, Kaggle Parfumo, FragDB (fragrances.csv), and Fragella exports are recognized. The compact index is saved in your vault and searched offline.",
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
		links.createSpan({ text: " · " });
		links.createEl("a", {
			text: "FragDB",
			href: "https://github.com/FragDB/fragrance-database",
			attr: { rel: "noopener noreferrer", target: "_blank" },
		});

		const textarea = contentEl.createEl("textarea", {
			cls: "fragrance-db-textarea",
			attr: { "aria-label": "Fragrance JSON, JSONL, or CSV data" },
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
		sourceInput.placeholder = "imports/fragrances.csv or imports/fragrances.json";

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
			const raw = fromVault ? await this.readVaultDataset(sourcePath) : pasted.trim();
			if (this.closed) return;
			if (!raw) {
				status.setText("Paste JSON/JSONL/CSV or enter a vault path to an existing dataset file.");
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

	private async readVaultDataset(input: string): Promise<string> {
		const path = safePath(input);
		const lower = path?.toLowerCase() ?? "";
		if (!path || (!lower.endsWith(".json") && !lower.endsWith(".jsonl") && !lower.endsWith(".csv"))) {
			throw new Error("The source path must be a .json, .jsonl, or .csv file inside the vault.");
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
