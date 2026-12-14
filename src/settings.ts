import {
	App,
	Notice,
	PluginSettingTab,
	SecretComponent,
	Setting,
	type SettingDefinitionItem,
	TFolder,
	normalizePath,
	requireApiVersion,
} from "obsidian";
import { type ProviderId, isProviderId } from "./api";
import { clip, vaultRelativePath } from "./format";
import { IndexBuilderModal } from "./modals";
import type FragranceDBPlugin from "./main";

export interface FragranceDBSettings {
	/** Active online API provider when search mode allows network calls. */
	apiProvider: ProviderId;
	/** Legacy plaintext Fragella key for Obsidian < 1.11.4; migrated to SecretStorage on 1.11.4+. */
	apiKey: string;
	/** Secret ID in Obsidian SecretStorage (1.11.4+) for Fragella. Never stores the raw key. */
	apiKeySecret: string;
	/** Legacy plaintext RapidAPI key for Obsidian < 1.11.4; migrated to SecretStorage on 1.11.4+. */
	rapidApiKey: string;
	/** Secret ID in Obsidian SecretStorage (1.11.4+) for RapidAPI FragranceFinder. */
	rapidApiKeySecret: string;
	outputFolder: string;
	templatePath: string;
	fileNameFormat: string;
	openAfterCreate: boolean;
	loadRemoteImages: boolean;
	localIndexPath: string;
	searchMode: "local" | "api" | "local-then-api";
}

export const DEFAULT_SETTINGS: FragranceDBSettings = {
	apiProvider: "fragella",
	apiKey: "",
	apiKeySecret: "",
	rapidApiKey: "",
	rapidApiKeySecret: "",
	outputFolder: "Fragrances",
	templatePath: "",
	fileNameFormat: "{{brand}} - {{name}}",
	openAfterCreate: true,
	loadRemoteImages: true,
	localIndexPath: "",
	searchMode: "local-then-api",
};

export const MAX_INDEX_BYTES = 20 * 1024 * 1024;
export const DEFAULT_SECRET_ID = "fragella-api-key";
export const DEFAULT_RAPIDAPI_SECRET_ID = "rapidapi-fragrance-key";

export type IndexStatus = "none" | "loaded" | "missing" | "bad-path" | "too-large" | "invalid";

export const INDEX_STATUS_TEXT: Record<IndexStatus, string> = {
	none: "No index file is configured.",
	loaded: "Index loaded.",
	missing: "Index file was not found.",
	"bad-path": "The index path must be a .json file inside the vault.",
	"too-large": "The index is larger than 20 MB and was not loaded.",
	invalid: "Couldn't read the index. Check that it is a JSON array of fragrances.",
};

const PROVIDER_OPTIONS: Record<ProviderId, string> = {
	fragella: "Fragella (API key, 100k+ catalog)",
	scento: "Scento (free, no key, ~1,600 catalog)",
	rapidapi: "RapidAPI — FragranceFinder (API key, 84k+ & dupes)",
	"open-beauty-facts": "Open Beauty Facts (free, no key, barcodes & allergens)",
};

/** Validate a user path (no absolute or parent segments), then normalize it for Obsidian. */
export function safePath(input: string): string | null {
	const relative = vaultRelativePath(input);
	return relative ? normalizePath(relative) : null;
}

export async function ensureFolder(app: App, folder: string): Promise<void> {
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

function validateOutputFolder(value: string): string | void {
	const trimmed = value.trim();
	if (!trimmed) return;
	if (!safePath(trimmed)) return "Use a vault-relative folder path without .. segments.";
}

function validateTemplatePath(value: string): string | void {
	const trimmed = value.trim();
	if (!trimmed) return;
	const path = safePath(trimmed);
	if (!path || !path.toLowerCase().endsWith(".md")) {
		return "Use a vault-relative .md path without .. segments.";
	}
}

function templateDescription(): DocumentFragment {
	return createFragment((frag) => {
		frag.append(
			"Optional vault path to a Markdown template. In frontmatter, wrap text tokens in double quotes and leave list tokens unquoted (accords: {{accords_list}}). ",
			"Supports {{name}}, {{brand}}, {{year}}, {{oil_type}}, {{gender}}, {{country}}, {{price}}, {{price_value}}, {{longevity}}, {{sillage}}, {{rating}}, {{popularity}}, {{confidence}}, {{accords}}, {{top_notes}}, {{middle_notes}}, {{base_notes}}, {{all_notes}}, {{allergens}}, {{barcode}}, {{best_season}}, {{best_occasion}}, {{season_ranking}}, {{occasion_ranking}}, {{image}}, {{purchase_url}}, plus *_list variants.",
		);
	});
}

export class FragranceDBSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: FragranceDBPlugin) {
		super(app, plugin);
	}

	private refresh(): void {
		if (requireApiVersion("1.13.0")) this.update();
		else this.renderLegacy();
	}

	private indexStatusSummary(): string {
		return this.plugin.localIndex.length
			? `Index loaded: ${this.plugin.localIndex.length.toLocaleString()} fragrances.`
			: "No index loaded.";
	}

	private keyStorageDesc(host: string): string {
		return requireApiVersion("1.11.4")
			? `Optional. Stored in Obsidian secret storage (OS keychain), not in data.json, and sent only to ${host}.`
			: `Optional. Stored locally in data.json and sent only to ${host}.`;
	}

	private renderLocalIndexSetting(setting: Setting): void {
		setting
			.setDesc(`Vault path of the JSON index. Click Reload to apply changes. ${this.indexStatusSummary()}`)
			.addText((text) => text
				.setPlaceholder("fragrance-index.json")
				.setValue(this.plugin.settings.localIndexPath)
				.onChange(async (value) => {
					this.plugin.settings.localIndexPath = clip(value, 300);
					await this.plugin.saveSettings();
				}))
			.addButton((button) => button.setButtonText("Reload").onClick(async () => {
				button.setDisabled(true);
				try {
					const status = await this.plugin.loadLocalIndex();
					new Notice(status === "loaded"
						? `Loaded ${this.plugin.localIndex.length.toLocaleString()} fragrances.`
						: INDEX_STATUS_TEXT[status]);
					this.refresh();
				} finally {
					button.setDisabled(false);
				}
			}));
	}

	private renderFragellaKeySetting(setting: Setting): void {
		if (requireApiVersion("1.11.4")) {
			setting
				.addComponent((el) => new SecretComponent(this.app, el)
					.setValue(this.plugin.settings.apiKeySecret)
					.onChange(async (value) => {
						this.plugin.settings.apiKeySecret = clip(value ?? "", 120);
						this.plugin.settings.apiKey = "";
						await this.plugin.saveSettings();
					}))
				.addButton((button) => button.setButtonText("Check usage").onClick(() => void this.plugin.showUsage()));
			return;
		}
		setting
			.addText((text) => {
				text.inputEl.type = "password";
				text.inputEl.autocomplete = "off";
				text.setPlaceholder("Fragella API key")
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = clip(value, 256).replace(/\s/g, "");
						await this.plugin.saveSettings();
					});
			})
			.addButton((button) => button.setButtonText("Check usage").onClick(() => void this.plugin.showUsage()));
	}

	private renderRapidApiKeySetting(setting: Setting): void {
		if (requireApiVersion("1.11.4")) {
			setting.addComponent((el) => new SecretComponent(this.app, el)
				.setValue(this.plugin.settings.rapidApiKeySecret)
				.onChange(async (value) => {
					this.plugin.settings.rapidApiKeySecret = clip(value ?? "", 120);
					this.plugin.settings.rapidApiKey = "";
					await this.plugin.saveSettings();
				}));
			return;
		}
		setting.addText((text) => {
			text.inputEl.type = "password";
			text.inputEl.autocomplete = "off";
			text.setPlaceholder("RapidAPI key")
				.setValue(this.plugin.settings.rapidApiKey)
				.onChange(async (value) => {
					this.plugin.settings.rapidApiKey = clip(value, 256).replace(/\s/g, "");
					await this.plugin.saveSettings();
				});
		});
	}

	override getControlValue(key: string): unknown {
		return this.plugin.settings[key as keyof FragranceDBSettings];
	}

	override async setControlValue(key: string, value: unknown): Promise<void> {
		switch (key) {
			case "searchMode":
				if (value === "local" || value === "api" || value === "local-then-api") {
					this.plugin.settings.searchMode = value;
				}
				break;
			case "apiProvider":
				if (isProviderId(value)) {
					this.plugin.settings.apiProvider = value;
				}
				break;
			case "outputFolder":
				if (typeof value === "string") this.plugin.settings.outputFolder = clip(value, 200);
				break;
			case "fileNameFormat":
				if (typeof value === "string") this.plugin.settings.fileNameFormat = value.slice(0, 120);
				break;
			case "templatePath":
				if (typeof value === "string") this.plugin.settings.templatePath = clip(value, 300);
				break;
			case "openAfterCreate":
				if (typeof value === "boolean") this.plugin.settings.openAfterCreate = value;
				break;
			case "loadRemoteImages":
				if (typeof value === "boolean") this.plugin.settings.loadRemoteImages = value;
				break;
			default:
				return;
		}
		await this.plugin.saveSettings();
	}

	override getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				items: [
					{
						name: "Search mode",
						desc: "Local search reads the index in your vault. API search calls the selected online provider. Local, then API searches the index first and uses the online provider when a note needs details or nothing matches locally.",
						control: {
							type: "dropdown",
							key: "searchMode",
							defaultValue: DEFAULT_SETTINGS.searchMode,
							options: {
								"local-then-api": "Local, then API",
								local: "Local only",
								api: "API only",
							},
						},
					},
					{
						name: "Load remote bottle images",
						desc: "Display bottle thumbnails from https image URLs in search results. Always disabled in local-only mode to keep offline searches strictly zero-network.",
						control: {
							type: "toggle",
							key: "loadRemoteImages",
							defaultValue: DEFAULT_SETTINGS.loadRemoteImages,
						},
					},
					{
						name: "Local index file",
						desc: "Vault path of the JSON index. Click Reload to apply changes.",
						render: (setting) => this.renderLocalIndexSetting(setting),
					},
					{
						name: "Build local index",
						desc: "Import a JSON, JSONL, or CSV dataset (Kaggle Fragrantica, Kaggle Parfumo, FragDB, or Fragella) so search stays on this device.",
						render: (setting) => {
							setting.addButton((button) => button.setButtonText("Open index builder").onClick(() => {
								new IndexBuilderModal(this.app, this.plugin, () => this.refresh()).open();
							}));
						},
					},
				],
			},
			{
				type: "group",
				heading: "Online providers",
				items: [
					{
						name: "API provider",
						desc: "Service used for online search and finding similar fragrances. Scento and Open Beauty Facts require no API key.",
						control: {
							type: "dropdown",
							key: "apiProvider",
							defaultValue: DEFAULT_SETTINGS.apiProvider,
							options: PROVIDER_OPTIONS,
						},
					},
					{
						name: "Fragella API key",
						desc: this.keyStorageDesc("api.fragella.com"),
						render: (setting) => this.renderFragellaKeySetting(setting),
					},
					{
						name: "RapidAPI key (FragranceFinder)",
						desc: this.keyStorageDesc("fragrancefinder-api.p.rapidapi.com"),
						render: (setting) => this.renderRapidApiKeySetting(setting),
					},
				],
			},
			{
				type: "group",
				heading: "Notes",
				items: [
					{
						name: "Output folder",
						desc: "Vault folder for new notes. Parent folders are created when missing.",
						control: {
							type: "folder",
							key: "outputFolder",
							placeholder: "Fragrances",
							defaultValue: DEFAULT_SETTINGS.outputFolder,
							validate: validateOutputFolder,
						},
					},
					{
						name: "File name format",
						desc: "Tokens: {{brand}}, {{name}}, {{year}}.",
						control: {
							type: "text",
							key: "fileNameFormat",
							placeholder: "{{brand}} - {{name}}",
							defaultValue: DEFAULT_SETTINGS.fileNameFormat,
						},
					},
					{
						name: "Template file",
						desc: templateDescription(),
						control: {
							type: "file",
							key: "templatePath",
							placeholder: "Templates/Fragrance Template.md",
							defaultValue: DEFAULT_SETTINGS.templatePath,
							filter: (file) => file.extension === "md",
							validate: validateTemplatePath,
						},
					},
					{
						name: "Open note after creating",
						control: {
							type: "toggle",
							key: "openAfterCreate",
							defaultValue: DEFAULT_SETTINGS.openAfterCreate,
						},
					},
				],
			},
		];
	}

	/** Fallback renderer for Obsidian versions prior to 1.13.0. */
	display() {
		this.renderLegacy();
	}

	private renderLegacy() {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Search mode")
			.setDesc("Local search reads the index in your vault. API search calls the selected online provider. Local, then API searches the index first and uses the online provider when a note needs details or nothing matches locally.")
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
			.setName("Load remote bottle images")
			.setDesc("Display bottle thumbnails from https image URLs in search results. Always disabled in local-only mode to keep offline searches strictly zero-network.")
			.addToggle((toggle) => toggle
				.setValue(this.plugin.settings.loadRemoteImages)
				.onChange(async (value) => {
					this.plugin.settings.loadRemoteImages = value;
					await this.plugin.saveSettings();
				}));

		this.renderLocalIndexSetting(new Setting(containerEl).setName("Local index file"));

		new Setting(containerEl)
			.setName("Build local index")
			.setDesc("Import a JSON, JSONL, or CSV dataset (Kaggle Fragrantica, Kaggle Parfumo, FragDB, or Fragella) so search stays on this device.")
			.addButton((button) => button.setButtonText("Open index builder").onClick(() => {
				new IndexBuilderModal(this.app, this.plugin, () => this.refresh()).open();
			}));

		new Setting(containerEl).setName("Online providers").setHeading();

		new Setting(containerEl)
			.setName("API provider")
			.setDesc("Service used for online search and finding similar fragrances. Scento and Open Beauty Facts require no API key.")
			.addDropdown((dropdown) => {
				for (const [id, label] of Object.entries(PROVIDER_OPTIONS)) dropdown.addOption(id, label);
				dropdown.setValue(this.plugin.settings.apiProvider).onChange(async (value) => {
					if (!isProviderId(value)) return;
					this.plugin.settings.apiProvider = value;
					await this.plugin.saveSettings();
				});
			});

		this.renderFragellaKeySetting(
			new Setting(containerEl)
				.setName("Fragella API key")
				.setDesc(this.keyStorageDesc("api.fragella.com")),
		);

		this.renderRapidApiKeySetting(
			new Setting(containerEl)
				.setName("RapidAPI key (FragranceFinder)")
				.setDesc(this.keyStorageDesc("fragrancefinder-api.p.rapidapi.com")),
		);

		new Setting(containerEl).setName("Notes").setHeading();

		new Setting(containerEl)
			.setName("Output folder")
			.setDesc("Vault folder for new notes. Parent folders are created when missing.")
			.addText((text) => text
				.setPlaceholder("Fragrances")
				.setValue(this.plugin.settings.outputFolder)
				.onChange(async (value) => {
					this.plugin.settings.outputFolder = clip(value, 200);
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("File name format")
			.setDesc("Tokens: {{brand}}, {{name}}, {{year}}.")
			.addText((text) => text
				.setPlaceholder("{{brand}} - {{name}}")
				.setValue(this.plugin.settings.fileNameFormat)
				.onChange(async (value) => {
					this.plugin.settings.fileNameFormat = value.slice(0, 120);
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("Template file")
			.setDesc(templateDescription())
			.addText((text) => text
				.setPlaceholder("Templates/Fragrance Template.md")
				.setValue(this.plugin.settings.templatePath)
				.onChange(async (value) => {
					this.plugin.settings.templatePath = clip(value, 300);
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
