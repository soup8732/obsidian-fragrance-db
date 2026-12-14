import { Notice, Plugin, TFile, normalizePath, requireApiVersion } from "obsidian";
import {
	type FragranceProvider,
	FragellaProvider,
	OpenBeautyFactsProvider,
	type ProviderId,
	RapidApiProvider,
	ScentoProvider,
	isProviderId,
} from "./api";
import {
	type Fragrance,
	type ProviderResult,
	type SearchKey,
	buildFragranceNote,
	buildSearchKeys,
	clip,
	formatFileName,
	isRecord,
	mergeFragrance,
	normalizeIndex,
	searchKey,
} from "./format";
import {
	BarcodeLookupModal,
	FragranceSearchModal,
	IndexBuilderModal,
	SimilarFragrancesModal,
} from "./modals";
import {
	DEFAULT_RAPIDAPI_SECRET_ID,
	DEFAULT_SECRET_ID,
	DEFAULT_SETTINGS,
	type FragranceDBSettings,
	FragranceDBSettingTab,
	INDEX_STATUS_TEXT,
	type IndexStatus,
	MAX_INDEX_BYTES,
	ensureFolder,
	safePath,
} from "./settings";

export default class FragranceDBPlugin extends Plugin {
	settings: FragranceDBSettings = { ...DEFAULT_SETTINGS };
	readonly fragellaProvider = new FragellaProvider(() => this.readKey(this.settings.apiKeySecret, this.settings.apiKey));
	readonly scentoProvider = new ScentoProvider();
	readonly rapidApiProvider = new RapidApiProvider(() => this.readKey(this.settings.rapidApiKeySecret, this.settings.rapidApiKey));
	readonly obfProvider = new OpenBeautyFactsProvider();
	private readonly providers: Record<ProviderId, FragranceProvider> = {
		fragella: this.fragellaProvider,
		scento: this.scentoProvider,
		rapidapi: this.rapidApiProvider,
		"open-beauty-facts": this.obfProvider,
	};
	localIndex: Fragrance[] = [];
	searchKeys: SearchKey[] = [];
	private indexLoadGen = 0;

	async onload() {
		await this.loadSettings();
		await this.migrateLegacyApiKeys();

		this.addRibbonIcon("search", "Search fragrances", () => this.openSearchModal());
		this.addCommand({ id: "search-fragrance", name: "Search fragrance", callback: () => this.openSearchModal() });
		this.addCommand({ id: "find-similar", name: "Find similar fragrances", callback: () => this.openSimilarModal() });
		this.addCommand({ id: "lookup-barcode", name: "Lookup fragrance by barcode", callback: () => this.openBarcodeModal() });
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
				if (status !== "loaded" && status !== "none") {
					new Notice(`Fragrance DB: ${INDEX_STATUS_TEXT[status]}`);
				}
			});
		});
	}

	onunload() {
		this.indexLoadGen++;
		this.localIndex = [];
		this.searchKeys = [];
	}

	async loadSettings() {
		const data: unknown = await this.loadData();
		const stored = isRecord(data) ? data : {};
		const mode = stored.searchMode;
		this.settings = {
			apiProvider: isProviderId(stored.apiProvider) ? stored.apiProvider : DEFAULT_SETTINGS.apiProvider,
			apiKey: clip(typeof stored.apiKey === "string" ? stored.apiKey : "", 256).replace(/\s/g, ""),
			apiKeySecret: clip(typeof stored.apiKeySecret === "string" ? stored.apiKeySecret : "", 120),
			rapidApiKey: clip(typeof stored.rapidApiKey === "string" ? stored.rapidApiKey : "", 256).replace(/\s/g, ""),
			rapidApiKeySecret: clip(typeof stored.rapidApiKeySecret === "string" ? stored.rapidApiKeySecret : "", 120),
			outputFolder: clip(typeof stored.outputFolder === "string" ? stored.outputFolder : "", 200) || DEFAULT_SETTINGS.outputFolder,
			templatePath: clip(typeof stored.templatePath === "string" ? stored.templatePath : "", 300),
			fileNameFormat: clip(typeof stored.fileNameFormat === "string" ? stored.fileNameFormat : "", 120) || DEFAULT_SETTINGS.fileNameFormat,
			openAfterCreate: stored.openAfterCreate !== false,
			loadRemoteImages: stored.loadRemoteImages !== false,
			localIndexPath: clip(typeof stored.localIndexPath === "string" ? stored.localIndexPath : "", 300),
			searchMode: mode === "local" || mode === "api" || mode === "local-then-api" ? mode : DEFAULT_SETTINGS.searchMode,
		};
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private readKey(secretId: string, legacy: string): string {
		if (requireApiVersion("1.11.4")) {
			const id = secretId.trim();
			if (id) {
				const secret = this.app.secretStorage.getSecret(id);
				if (typeof secret === "string") return clip(secret, 256).replace(/\s/g, "");
			}
			// Fallback if a legacy key could not be migrated into SecretStorage.
			return legacy;
		}
		return legacy;
	}

	getActiveProvider(): FragranceProvider {
		return this.providers[this.settings.apiProvider];
	}

	shouldLoadRemoteImages(): boolean {
		return this.settings.loadRemoteImages && this.settings.searchMode !== "local";
	}

	private async migrateLegacyApiKeys(): Promise<void> {
		if (requireApiVersion("1.11.4")) {
			let changed = false;
			if (this.settings.apiKey.trim()) {
				const secretId = this.settings.apiKeySecret.trim() || DEFAULT_SECRET_ID;
				try {
					this.app.secretStorage.setSecret(secretId, this.settings.apiKey.trim());
					this.settings.apiKeySecret = secretId;
					this.settings.apiKey = "";
					changed = true;
				} catch {
					// Keep legacy key available if OS secret storage is unavailable.
				}
			}
			if (this.settings.rapidApiKey.trim()) {
				const secretId = this.settings.rapidApiKeySecret.trim() || DEFAULT_RAPIDAPI_SECRET_ID;
				try {
					this.app.secretStorage.setSecret(secretId, this.settings.rapidApiKey.trim());
					this.settings.rapidApiKeySecret = secretId;
					this.settings.rapidApiKey = "";
					changed = true;
				} catch {
					// Keep legacy key available if OS secret storage is unavailable.
				}
			}
			if (changed) await this.saveSettings();
		}
	}

	setLocalIndex(index: Fragrance[]) {
		this.indexLoadGen++;
		this.localIndex = index;
		this.searchKeys = buildSearchKeys(index);
	}

	async loadLocalIndex(): Promise<IndexStatus> {
		const gen = ++this.indexLoadGen;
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
			const raw = await this.app.vault.read(file);
			if (gen !== this.indexLoadGen) return this.localIndex.length ? "loaded" : "none";
			const index = normalizeIndex(JSON.parse(raw));
			this.localIndex = index;
			this.searchKeys = buildSearchKeys(index);
			return index.length ? "loaded" : "invalid";
		} catch {
			return "invalid";
		}
	}

	findLocalMatch(target: Fragrance): Fragrance | null {
		if (!this.localIndex.length) return null;
		const targetBrand = searchKey(target.brand);
		const targetName = searchKey(target.name);
		if (!targetBrand || !targetName) return null;
		for (let i = 0; i < this.localIndex.length; i++) {
			const key = this.searchKeys[i];
			const row = this.localIndex[i];
			if (!key || !row) continue;
			if (key.brand === targetBrand && (key.name === targetName || targetName.includes(key.name))) {
				return row;
			}
		}
		return null;
	}

	private getActiveNoteQuery(): string {
		const file = this.app.workspace.getActiveFile();
		if (!file) return "";
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		if (!isRecord(fm)) return "";
		const name = typeof fm.name === "string" ? clip(fm.name, 100) : "";
		const brand = typeof fm.brand === "string" ? clip(fm.brand, 100) : "";
		if (!name) return "";
		return brand ? `${brand} ${name}` : name;
	}

	openSearchModal() {
		const mode = this.settings.searchMode;
		const provider = this.getActiveProvider();
		const canLocal = this.localIndex.length > 0 && mode !== "api";
		const canApi = mode !== "local" && provider.isConfigured();
		if (!canLocal && !canApi) {
			new Notice(`Fragrance DB needs a local index or a configured provider (${provider.name}). Open settings to configure one.`);
			return;
		}
		new FragranceSearchModal(this.app, this, (result, source) => void this.handleResult(result, source)).open();
	}

	openSimilarModal() {
		if (this.settings.searchMode === "local") {
			new Notice("Switch search mode from Local only in settings to search for similar fragrances online.");
			return;
		}
		const active = this.getActiveProvider();
		let provider: FragranceProvider | null = null;
		if (active.supportsSimilar && active.isConfigured()) {
			provider = active;
		} else if (this.fragellaProvider.isConfigured()) {
			provider = this.fragellaProvider;
		} else if (this.rapidApiProvider.isConfigured()) {
			provider = this.rapidApiProvider;
		} else {
			provider = this.scentoProvider;
		}
		new SimilarFragrancesModal(
			this.app,
			this,
			provider,
			this.getActiveNoteQuery(),
			(result, source) => void this.handleResult(result, source),
		).open();
	}

	openBarcodeModal() {
		if (this.settings.searchMode === "local") {
			new Notice("Switch search mode from Local only in settings to look up barcodes via Open Beauty Facts.");
			return;
		}
		new BarcodeLookupModal(this.app, this, (frag) => void this.createNoteSafe(frag)).open();
	}

	async showUsage() {
		if (!this.fragellaProvider.isConfigured()) {
			new Notice("Add a Fragella API key in settings first.");
			return;
		}
		try {
			const usage = await this.fragellaProvider.checkUsage();
			new Notice(`Fragella ${usage.plan}: ${usage.requestsMade} used, ${usage.requestsRemaining} remaining, resets ${usage.reset}.`);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Couldn't check Fragella usage.");
		}
	}

	private async handleResult(result: ProviderResult, sourceProvider?: FragranceProvider) {
		try {
			const enricher = sourceProvider ?? this.getActiveProvider();
			if (
				!result.fragrance.complete
				&& this.settings.searchMode !== "local"
				&& enricher.isConfigured()
				&& typeof enricher.fetchDetails === "function"
			) {
				const pending = new Notice(`Fetching ${result.fragrance.name} from ${enricher.name}.`, 0);
				let fragToSave = result.fragrance;
				try {
					const full = await enricher.fetchDetails(result);
					if (full) fragToSave = mergeFragrance(full, result.fragrance);
					else new Notice(`${enricher.name} had no exact match. Using available data.`);
				} catch (error) {
					new Notice(error instanceof Error ? `Using available data. ${error.message}` : "Using available data.");
				} finally {
					pending.hide();
				}
				await this.createNote(fragToSave);
				return;
			}
			await this.createNote(result.fragrance);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Couldn't create fragrance note.");
		}
	}

	private async createNoteSafe(frag: Fragrance) {
		try {
			await this.createNote(frag);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : "Couldn't create fragrance note.");
		}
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

		const configuredFolder = this.settings.outputFolder.trim();
		const folder = configuredFolder ? safePath(configuredFolder) : DEFAULT_SETTINGS.outputFolder;
		if (!folder) {
			new Notice("Fragrance DB: the output folder must be a valid path inside the vault.");
			return;
		}
		const fileName = formatFileName(this.settings.fileNameFormat || DEFAULT_SETTINGS.fileNameFormat, frag);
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
		if (existing) {
			new Notice(`Couldn't create note: "${filePath}" already exists and is not a file.`);
			return;
		}
		try {
			const file = await this.app.vault.create(filePath, buildFragranceNote(frag, template));
			new Notice(`Created ${fileName}`);
			if (this.settings.openAfterCreate) await this.app.workspace.getLeaf(false).openFile(file);
		} catch (error) {
			new Notice(error instanceof Error ? `Couldn't create note: ${error.message}` : "Couldn't create note.");
		}
	}
}
