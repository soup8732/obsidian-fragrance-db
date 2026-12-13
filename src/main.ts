import { Notice, Plugin, TFile, normalizePath, requireApiVersion } from "obsidian";
import { FragellaAPI } from "./api";
import {
	type Fragrance,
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
import { FragranceSearchModal, IndexBuilderModal } from "./modals";
import {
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
	api: FragellaAPI = new FragellaAPI(() => this.getApiKey());
	localIndex: Fragrance[] = [];
	searchKeys: SearchKey[] = [];
	private indexLoadGen = 0;

	async onload() {
		await this.loadSettings();
		await this.migrateLegacyApiKey();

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
			apiKey: clip(typeof stored.apiKey === "string" ? stored.apiKey : "", 256).replace(/\s/g, ""),
			apiKeySecret: clip(typeof stored.apiKeySecret === "string" ? stored.apiKeySecret : "", 120),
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

	getApiKey(): string {
		if (requireApiVersion("1.11.4")) {
			const id = this.settings.apiKeySecret.trim();
			if (id) {
				const secret = this.app.secretStorage.getSecret(id);
				if (typeof secret === "string") return clip(secret, 256).replace(/\s/g, "");
			}
			// Fallback if a legacy key could not be migrated into SecretStorage.
			return this.settings.apiKey;
		}
		return this.settings.apiKey;
	}

	hasApiKey(): boolean {
		return this.getApiKey().length > 0;
	}

	shouldLoadRemoteImages(): boolean {
		return this.settings.loadRemoteImages && this.settings.searchMode !== "local";
	}

	private async migrateLegacyApiKey(): Promise<void> {
		if (!requireApiVersion("1.11.4")) return;
		const legacy = this.settings.apiKey.trim();
		if (!legacy) return;
		const secretId = this.settings.apiKeySecret.trim() || DEFAULT_SECRET_ID;
		try {
			this.app.secretStorage.setSecret(secretId, legacy);
			this.settings.apiKeySecret = secretId;
			this.settings.apiKey = "";
			await this.saveSettings();
		} catch {
			// Keep legacy key available if OS secret storage is unavailable.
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

	openSearchModal() {
		const mode = this.settings.searchMode;
		const canLocal = this.localIndex.length > 0 && mode !== "api";
		const canApi = mode !== "local" && this.hasApiKey();
		if (!canLocal && !canApi) {
			new Notice("Fragrance DB needs a local index or a Fragella API key. Open settings to add one.");
			return;
		}
		new FragranceSearchModal(this.app, this, (result) => void this.handleResult(result)).open();
	}

	async showUsage() {
		if (!this.hasApiKey()) {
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
		try {
			if (!result.complete && this.hasApiKey() && this.settings.searchMode !== "local") {
				const pending = new Notice(`Fetching ${result.name} from Fragella.`, 0);
				let fragToSave = result;
				try {
					const matches = await this.api.search(`${result.brand} ${result.name}`, 5);
					const targetName = searchKey(result.name);
					const targetBrand = searchKey(result.brand);
					const exact = matches.find((item) => searchKey(item.name) === targetName && searchKey(item.brand) === targetBrand);
					if (exact) fragToSave = mergeFragrance(exact, result);
					else new Notice("Fragella had no exact match. Using local data.");
				} catch (error) {
					new Notice(error instanceof Error ? `Using local data. ${error.message}` : "Using local data.");
				} finally {
					pending.hide();
				}
				await this.createNote(fragToSave);
				return;
			}
			await this.createNote(result);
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
