import {
	App,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	normalizePath,
} from "obsidian";

// ─── Types ────────────────────────────────────────────────────────────────────

interface FragranceNote {
	name: string;
	imageUrl?: string;
}

interface FragranceResult {
	Name: string;
	Brand: string;
	Year?: string;
	Gender?: string;
	OilType?: string;
	Country?: string;
	Price?: string;
	"Price Value"?: string;
	Longevity?: string;
	Sillage?: string;
	Popularity?: string;
	Confidence?: string;
	rating?: string;
	"Image URL"?: string;
	"Purchase URL"?: string;
	"Main Accords"?: string[];
	"Main Accords Percentage"?: Record<string, string>;
	"General Notes"?: string[];
	"Season Ranking"?: { name: string; score: number }[];
	"Occasion Ranking"?: { name: string; score: number }[];
	"Image Fallbacks"?: string[];
	Notes?: {
		Top?: FragranceNote[];
		Middle?: FragranceNote[];
		Base?: FragranceNote[];
	};
}

// Lean entry used in the local search index
interface IndexEntry {
	Name: string;
	Brand: string;
	Year?: string;
	Gender?: string;
	OilType?: string;
	"Image URL"?: string;
	"Main Accords"?: string[];
	_full?: FragranceResult;
}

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

// ─── Fragella API ─────────────────────────────────────────────────────────────

class FragellaAPI {
	private baseUrl = "https://api.fragella.com/api/v1";
	private apiKey: string;
	constructor(apiKey: string) { this.apiKey = apiKey; }
	private h() { return { "x-api-key": this.apiKey }; }

	async search(query: string, limit = 12): Promise<FragranceResult[]> {
		const r = await fetch(`${this.baseUrl}/fragrances?search=${encodeURIComponent(query)}&limit=${limit}`, { headers: this.h() });
		if (!r.ok) throw new Error(`Fragella ${r.status}: ${r.statusText}`);
		return r.json();
	}

	async checkUsage(): Promise<{ plan: string; requests_made: number; requests_remaining: number; reset: string }> {
		const r = await fetch(`${this.baseUrl}/usage`, { headers: this.h() });
		if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
		const d = await r.json();
		return {
			plan: d.plan ?? "unknown",
			requests_made: d.usage?.requests_made ?? 0,
			requests_remaining: d.usage?.requests_remaining ?? 0,
			reset: d.billing_period?.end ? new Date(d.billing_period.end).toLocaleDateString() : "unknown",
		};
	}
}

// ─── Local Fuzzy Search (trigram) ─────────────────────────────────────────────

function buildTrigrams(s: string): Set<string> {
	const out = new Set<string>();
	const t = s.toLowerCase().replace(/[^a-z0-9 ]/g, " ");
	for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
	return out;
}

function trigramScore(query: string, target: string): number {
	const qg = buildTrigrams(query);
	const tg = buildTrigrams(target);
	if (!qg.size || !tg.size) return 0;
	let hits = 0;
	for (const g of qg) if (tg.has(g)) hits++;
	return hits / qg.size;
}

function localSearch(index: IndexEntry[], query: string, limit = 12): IndexEntry[] {
	const q = query.toLowerCase().trim();
	if (!q) return [];
	return index
		.map((entry) => {
			const combined = `${entry.Name} ${entry.Brand}`.toLowerCase();
			const exact = combined.includes(q) ? 1.0 : 0;
			const score = exact + trigramScore(q, combined);
			return { entry, score };
		})
		.filter((x) => x.score > 0.1)
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((x) => x.entry);
}

// ─── Search Modal ─────────────────────────────────────────────────────────────

class FragranceSearchModal extends Modal {
	private plugin: FragranceDBPlugin;
	private onChoose: (result: FragranceResult | IndexEntry) => void;
	private results: (FragranceResult | IndexEntry)[] = [];
	private selectedIndex = -1;
	private resultEls: HTMLElement[] = [];

	constructor(app: App, plugin: FragranceDBPlugin, onChoose: (r: FragranceResult | IndexEntry) => void) {
		super(app);
		this.plugin = plugin;
		this.onChoose = onChoose;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.style.cssText = "padding:16px;min-width:480px;";

		contentEl.createEl("h3", { text: "🔍 Search Fragrances" }).style.margin = "0 0 8px";

		const hasIndex = this.plugin.localIndex.length > 0;
		const hint = contentEl.createEl("p");
		hint.style.cssText = "font-size:0.78em;opacity:0.55;margin:0 0 10px;";
		hint.textContent = hasIndex
			? `📦 Local: ${this.plugin.localIndex.length.toLocaleString()} fragrances — instant, no API used`
			: "🌐 API mode — one request per search. Load a local index for free unlimited search.";

		const row = contentEl.createDiv();
		row.style.cssText = "display:flex;gap:8px;margin-bottom:8px;";

		const input = row.createEl("input", { type: "text" });
		input.placeholder = hasIndex ? "Type to search…" : "Enter query then press Enter";
		input.style.cssText = "flex:1;padding:8px 12px;border-radius:6px;font-size:1em;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);";

		const btn = row.createEl("button", { text: hasIndex ? "Search" : "Search API" });
		btn.style.cssText = "padding:8px 16px;border-radius:6px;cursor:pointer;white-space:nowrap;";
		if (!hasIndex && !this.plugin.settings.apiKey) btn.disabled = true;

		const status = contentEl.createEl("p", { text: "" });
		status.style.cssText = "font-size:0.82em;opacity:0.6;min-height:1.2em;margin:0 0 8px;";

		const list = contentEl.createDiv();
		list.style.cssText = "max-height:420px;overflow-y:auto;";

		// Local search fires on every keypress
		if (hasIndex) {
			input.addEventListener("input", () => {
				const q = input.value.trim();
				if (q.length < 2) { list.empty(); status.textContent = ""; this.results = []; return; }
				this.results = localSearch(this.plugin.localIndex, q, 12);
				status.textContent = this.results.length ? `${this.results.length} results` : "No results.";
				this.renderResults(list);
			});
		}

		// API search fires on explicit submit
		const doAPI = async () => {
			const q = input.value.trim();
			if (q.length < 2) { status.textContent = "Type at least 2 characters."; return; }
			if (!this.plugin.settings.apiKey) { status.textContent = "⚠️ No API key in settings."; return; }
			btn.disabled = true; btn.textContent = "Searching…";
			list.empty(); this.results = []; this.resultEls = []; this.selectedIndex = -1;
			try {
				this.results = await this.plugin.api.search(q, 12);
				status.textContent = this.results.length ? `${this.results.length} results — click or ↑↓ Enter` : "No results.";
				this.renderResults(list);
			} catch (e) {
				status.textContent = `Error: ${(e as Error).message}`;
			} finally { btn.disabled = false; btn.textContent = "Search API"; }
		};

		btn.addEventListener("click", doAPI);

		input.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				if (this.results.length && this.selectedIndex >= 0) {
					e.preventDefault(); this.close(); this.onChoose(this.results[this.selectedIndex]);
				} else if (!hasIndex) {
					doAPI();
				} else if (this.results.length) {
					this.close(); this.onChoose(this.results[0]);
				}
			} else if (e.key === "ArrowDown") { e.preventDefault(); this.moveSelection(1); }
			else if (e.key === "ArrowUp") { e.preventDefault(); this.moveSelection(-1); }
		});

		input.focus();
	}

	private moveSelection(dir: number) {
		if (!this.resultEls.length) return;
		if (this.selectedIndex >= 0) this.resultEls[this.selectedIndex].style.background = "";
		this.selectedIndex = Math.max(0, Math.min(this.resultEls.length - 1, this.selectedIndex + dir));
		this.resultEls[this.selectedIndex].style.background = "var(--background-secondary-alt)";
		this.resultEls[this.selectedIndex].scrollIntoView({ block: "nearest" });
	}

	private renderResults(container: HTMLElement) {
		container.empty(); this.resultEls = []; this.selectedIndex = -1;
		for (let i = 0; i < this.results.length; i++) {
			const item = this.results[i];
			const isLocalOnly = !(item as FragranceResult).Notes && !(item as FragranceResult)["Season Ranking"];
			const el = container.createDiv();
			el.style.cssText = "display:flex;align-items:center;gap:10px;padding:8px 6px;cursor:pointer;border-radius:5px;border-bottom:1px solid var(--background-modifier-border);";

			const imgUrl = (item as FragranceResult)["Image URL"] ?? (item as IndexEntry)["Image URL"];
			if (imgUrl) {
				const img = el.createEl("img", { attr: { src: imgUrl, loading: "lazy" } });
				img.style.cssText = "width:38px;height:38px;object-fit:contain;border-radius:4px;flex-shrink:0;";
			} else {
				const ph = el.createDiv();
				ph.style.cssText = "width:38px;height:38px;border-radius:4px;background:var(--background-secondary);flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:1.3em;";
				ph.textContent = "🧴";
			}

			const info = el.createDiv();
			info.style.cssText = "display:flex;flex-direction:column;flex:1;min-width:0;";
			const nameEl = info.createEl("span", { text: item.Name });
			nameEl.style.cssText = "font-weight:600;font-size:0.92em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
			const meta = [item.Brand, item.Year, (item as IndexEntry).OilType, item.Gender].filter(Boolean).join(" · ");
			info.createEl("span", { text: meta }).style.cssText = "font-size:0.76em;opacity:0.6;";
			const accords = ((item as IndexEntry)["Main Accords"] ?? []).slice(0, 4).join(", ");
			if (accords) info.createEl("span", { text: accords }).style.cssText = "font-size:0.72em;opacity:0.42;font-style:italic;";

			if (isLocalOnly && this.plugin.settings.apiKey) {
				const badge = el.createEl("span", { text: "→ API" });
				badge.style.cssText = "font-size:0.65em;padding:2px 5px;border-radius:3px;background:var(--background-secondary);opacity:0.5;flex-shrink:0;";
				badge.title = "Will fetch full data from Fragella API when selected";
			}

			el.addEventListener("mouseenter", () => {
				this.resultEls.forEach(e => e.style.background = ""); el.style.background = "var(--background-secondary)"; this.selectedIndex = i;
			});
			el.addEventListener("mouseleave", () => { if (this.selectedIndex !== i) el.style.background = ""; });
			el.addEventListener("click", () => { this.close(); this.onChoose(item); });
			this.resultEls.push(el);
		}
	}

	onClose() { this.contentEl.empty(); }
}

// ─── Index Builder Modal ──────────────────────────────────────────────────────

class IndexBuilderModal extends Modal {
	private plugin: FragranceDBPlugin;
	constructor(app: App, plugin: FragranceDBPlugin) { super(app); this.plugin = plugin; }

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.style.cssText = "padding:16px;max-width:620px;";
		contentEl.createEl("h3", { text: "📦 Build Local Search Index" });
		contentEl.createEl("p", {
			text: "Paste a JSON array of fragrance objects below. Supports the Kaggle Fragrantica dataset, Kaggle Parfumo dataset, and raw Fragella API responses. The plugin extracts a lean search index (name, brand, year, gender, accords) and saves it to your vault for free instant search.",
		}).style.cssText = "font-size:0.85em;opacity:0.7;margin-bottom:8px;";

		const links = contentEl.createEl("p");
		links.style.cssText = "font-size:0.82em;margin-bottom:12px;";
		links.innerHTML = `📥 Free datasets: <a href="https://www.kaggle.com/datasets/olgagmiufana1/fragrantica-com-fragrance-dataset">Kaggle Fragrantica (~20k)</a> &nbsp;·&nbsp; <a href="https://www.kaggle.com/datasets/olgagmiufana1/parfumo-fragrance-dataset">Kaggle Parfumo</a>`;

		const textarea = contentEl.createEl("textarea");
		textarea.placeholder = '[{"Name":"Dior Sauvage","Brand":"Christian Dior","Year":"2015",...}, ...]';
		textarea.style.cssText = "width:100%;height:150px;font-family:monospace;font-size:0.78em;padding:8px;border-radius:4px;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);margin-bottom:10px;resize:vertical;box-sizing:border-box;";

		const nameRow = contentEl.createDiv();
		nameRow.style.cssText = "display:flex;gap:8px;align-items:center;margin-bottom:12px;";
		nameRow.createEl("label", { text: "Save as:" }).style.cssText = "white-space:nowrap;font-size:0.9em;";
		const nameInput = nameRow.createEl("input", { type: "text", value: "fragrance-index.json" });
		nameInput.style.cssText = "flex:1;padding:6px 10px;border-radius:4px;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);";

		const status = contentEl.createEl("p", { text: "" });
		status.style.cssText = "font-size:0.82em;min-height:1.4em;margin:0 0 8px;";

		const btnRow = contentEl.createDiv();
		btnRow.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
		const cancelBtn = btnRow.createEl("button", { text: "Cancel" });
		const buildBtn = btnRow.createEl("button", { text: "Build Index" });
		buildBtn.style.cssText = "padding:6px 18px;";

		cancelBtn.addEventListener("click", () => this.close());
		buildBtn.addEventListener("click", async () => {
			const raw = textarea.value.trim();
			if (!raw) { status.textContent = "⚠️ Paste JSON data first."; return; }
			buildBtn.disabled = true; buildBtn.textContent = "Processing…";
			try {
				let parsed: unknown[];
				try { parsed = JSON.parse(raw); if (!Array.isArray(parsed)) throw new Error("Expected a JSON array."); }
				catch { throw new Error("Invalid JSON — make sure it's a flat JSON array."); }

				// Support multiple field name conventions
				const index: IndexEntry[] = (parsed as Record<string, unknown>[]).map((f) => ({
					Name: String(f["Name"] ?? f["name"] ?? f["perfume_name"] ?? f["fragrance_name"] ?? ""),
					Brand: String(f["Brand"] ?? f["brand"] ?? f["brand_name"] ?? ""),
					Year: String(f["Year"] ?? f["year"] ?? f["release_year"] ?? ""),
					Gender: String(f["Gender"] ?? f["gender"] ?? ""),
					OilType: String(f["OilType"] ?? f["oil_type"] ?? f["concentration"] ?? ""),
					"Image URL": String(f["Image URL"] ?? f["image_url"] ?? f["imageUrl"] ?? ""),
					"Main Accords": (f["Main Accords"] ?? f["main_accords"] ?? f["accords"] ?? []) as string[],
				})).filter((e) => e.Name && e.Brand);

				if (!index.length) throw new Error("No valid entries found. Check field names in your JSON.");

				const fileName = nameInput.value.trim() || "fragrance-index.json";
				const filePath = normalizePath(fileName);
				const content = JSON.stringify(index);
				const existing = this.plugin.app.vault.getAbstractFileByPath(filePath);
				if (existing instanceof TFile) await this.plugin.app.vault.modify(existing, content);
				else await this.plugin.app.vault.create(filePath, content);

				this.plugin.settings.localIndexPath = filePath;
				await this.plugin.saveSettings();
				await this.plugin.loadLocalIndex();

				status.textContent = `✅ ${index.length.toLocaleString()} fragrances indexed → ${filePath}`;
				new Notice(`✅ Index built: ${index.length.toLocaleString()} fragrances`);
			} catch (e) {
				status.textContent = `❌ ${(e as Error).message}`;
			} finally { buildBtn.disabled = false; buildBtn.textContent = "Build Index"; }
		});
	}

	onClose() { this.contentEl.empty(); }
}

// ─── Note Builder ─────────────────────────────────────────────────────────────

function buildFragranceNote(frag: FragranceResult, template?: string): string {
	return template ? renderTemplate(template, frag) : buildDefaultNote(frag);
}

function buildDefaultNote(frag: FragranceResult): string {
	const accords = frag["Main Accords"] ?? [];
	const accordPct = frag["Main Accords Percentage"] ?? {};
	const topNotes = frag.Notes?.Top?.map((n) => n.name) ?? frag["General Notes"] ?? [];
	const midNotes = frag.Notes?.Middle?.map((n) => n.name) ?? [];
	const baseNotes = frag.Notes?.Base?.map((n) => n.name) ?? [];
	const allNotes = [...topNotes, ...midNotes, ...baseNotes];
	const seasons = [...(frag["Season Ranking"] ?? [])].sort((a, b) => b.score - a.score);
	const occasions = [...(frag["Occasion Ranking"] ?? [])].sort((a, b) => b.score - a.score);

	const fm = [
		"---",
		`name: "${frag.Name}"`,
		`brand: "${frag.Brand ?? ""}"`,
		`year: ${frag.Year ?? ""}`,
		`gender: "${frag.Gender ?? ""}"`,
		`oil_type: "${frag.OilType ?? ""}"`,
		`country: "${frag.Country ?? ""}"`,
		`price: ${frag.Price ?? ""}`,
		`price_value: "${frag["Price Value"] ?? ""}"`,
		`longevity: "${frag.Longevity ?? ""}"`,
		`sillage: "${frag.Sillage ?? ""}"`,
		`rating: ${frag.rating ?? ""}`,
		`popularity: "${frag.Popularity ?? ""}"`,
		`confidence: "${frag.Confidence ?? ""}"`,
		`accords: [${accords.map((a) => `"${a}"`).join(", ")}]`,
		`top_notes: [${topNotes.map((n) => `"${n}"`).join(", ")}]`,
		`middle_notes: [${midNotes.map((n) => `"${n}"`).join(", ")}]`,
		`base_notes: [${baseNotes.map((n) => `"${n}"`).join(", ")}]`,
		`all_notes: [${allNotes.map((n) => `"${n}"`).join(", ")}]`,
		`best_season: "${seasons[0]?.name ?? ""}"`,
		`best_occasion: "${occasions[0]?.name ?? ""}"`,
		`image: "${frag["Image URL"] ?? ""}"`,
		`purchase_url: "${frag["Purchase URL"] ?? ""}"`,
		`tags: [fragrance]`,
		"---",
	].join("\n");

	const body: string[] = [];
	if (frag["Image URL"]) body.push(`![${frag.Name}](${frag["Image URL"]})\n`);
	body.push(`# ${frag.Name}`);
	body.push(`**${frag.Brand ?? ""}** · ${frag.Year ?? ""} · ${frag.OilType ?? ""} · ${frag.Gender ?? ""}\n`);

	if (accords.length) {
		body.push("## Accords");
		body.push(accords.map((a) => accordPct[a] ? `\`${a}\` *(${accordPct[a]})*` : `\`${a}\``).join("  "));
		body.push("");
	}

	if (topNotes.length || midNotes.length || baseNotes.length) {
		body.push("## Note Pyramid");
		body.push("| Layer | Notes |"); body.push("| --- | --- |");
		if (topNotes.length) body.push(`| 🟡 **Top** | ${topNotes.join(", ")} |`);
		if (midNotes.length) body.push(`| 🟠 **Middle** | ${midNotes.join(", ")} |`);
		if (baseNotes.length) body.push(`| 🔴 **Base** | ${baseNotes.join(", ")} |`);
		body.push("");
	}

	body.push("## Performance");
	body.push("| Attribute | Value |"); body.push("| --- | --- |");
	body.push(`| Longevity | ${frag.Longevity ?? "—"} |`);
	body.push(`| Sillage | ${frag.Sillage ?? "—"} |`);
	body.push(`| Rating | ⭐ ${frag.rating ?? "—"} / 5 |`);
	body.push(`| Popularity | ${frag.Popularity ?? "—"} |`);
	body.push(`| Price | ${frag.Price ? "$" + frag.Price : "—"} |`);
	body.push(`| Value | ${frag["Price Value"] ?? "—"} |`);
	body.push(`| Country | ${frag.Country ?? "—"} |`);
	body.push("");

	if (seasons.length) {
		body.push("## When to Wear");
		body.push("**Seasons**");
		for (const s of seasons) body.push(`- ${cap(s.name)}: ${bar(s.score, 3)} *(${s.score.toFixed(2)})*`);
		body.push("");
		if (occasions.length) {
			body.push("**Occasions**");
			for (const o of occasions) body.push(`- ${cap(o.name)}: ${bar(o.score, 3)} *(${o.score.toFixed(2)})*`);
			body.push("");
		}
	}

	body.push("## My Notes");
	body.push("**Date tried:**\n**Where tried:**\n**My rating:**\n");
	body.push("*(write your impressions here)*\n");
	if (frag["Purchase URL"]) { body.push("---"); body.push(`[🛒 Purchase](${frag["Purchase URL"]})`); }

	return fm + "\n" + body.join("\n");
}

function renderTemplate(template: string, frag: FragranceResult): string {
	const top = frag.Notes?.Top?.map(n => n.name) ?? frag["General Notes"] ?? [];
	const mid = frag.Notes?.Middle?.map(n => n.name) ?? [];
	const base = frag.Notes?.Base?.map(n => n.name) ?? [];
	const accords = frag["Main Accords"] ?? [];
	const seasons = [...(frag["Season Ranking"] ?? [])].sort((a, b) => b.score - a.score);
	const occasions = [...(frag["Occasion Ranking"] ?? [])].sort((a, b) => b.score - a.score);
	const vars: Record<string, string> = {
		"{{name}}": frag.Name, "{{brand}}": frag.Brand ?? "", "{{year}}": frag.Year ?? "",
		"{{gender}}": frag.Gender ?? "", "{{oil_type}}": frag.OilType ?? "", "{{country}}": frag.Country ?? "",
		"{{price}}": frag.Price ?? "", "{{price_value}}": frag["Price Value"] ?? "",
		"{{longevity}}": frag.Longevity ?? "", "{{sillage}}": frag.Sillage ?? "",
		"{{rating}}": frag.rating ?? "", "{{popularity}}": frag.Popularity ?? "",
		"{{confidence}}": frag.Confidence ?? "", "{{accords}}": accords.join(", "),
		"{{top_notes}}": top.join(", "), "{{middle_notes}}": mid.join(", "),
		"{{base_notes}}": base.join(", "), "{{all_notes}}": [...top, ...mid, ...base].join(", "),
		"{{image}}": frag["Image URL"] ?? "", "{{purchase_url}}": frag["Purchase URL"] ?? "",
		"{{best_season}}": seasons[0]?.name ?? "", "{{best_occasion}}": occasions[0]?.name ?? "",
		"{{season_ranking}}": seasons.map(s => `${cap(s.name)} (${s.score.toFixed(2)})`).join(", "),
		"{{occasion_ranking}}": occasions.map(o => `${cap(o.name)} (${o.score.toFixed(2)})`).join(", "),
	};
	let r = template;
	for (const [k, v] of Object.entries(vars)) r = r.replaceAll(k, v);
	return r;
}

const bar = (score: number, max: number) => { const f = Math.max(0, Math.min(5, Math.round((score / max) * 5))); return "█".repeat(f) + "░".repeat(5 - f); };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const sanitize = (s: string) => s.replace(/[\\/:*?"<>|]/g, "-").trim();
const fmtName = (fmt: string, f: FragranceResult) =>
	sanitize(fmt.replace("{{brand}}", f.Brand ?? "Unknown").replace("{{name}}", f.Name).replace("{{year}}", f.Year ?? ""));

// ─── Main Plugin ──────────────────────────────────────────────────────────────

export default class FragranceDBPlugin extends Plugin {
	settings: FragranceDBSettings;
	api: FragellaAPI;
	localIndex: IndexEntry[] = [];

	async onload() {
		await this.loadSettings();
		this.api = new FragellaAPI(this.settings.apiKey);
		await this.loadLocalIndex();

		this.addRibbonIcon("search", "Search Fragrances", () => this.openSearchModal());

		this.addCommand({ id: "search-fragrance", name: "Search fragrance / cologne", callback: () => this.openSearchModal() });
		this.addCommand({ id: "build-index", name: "Build local search index from JSON", callback: () => new IndexBuilderModal(this.app, this).open() });
		this.addCommand({
			id: "check-usage", name: "Check Fragella API usage", callback: async () => {
				if (!this.settings.apiKey) { new Notice("No API key set."); return; }
				try {
					const u = await this.api.checkUsage();
					new Notice(`Fragella | Plan: ${u.plan} | Used: ${u.requests_made} | Remaining: ${u.requests_remaining} | Resets: ${u.reset}`);
				} catch (e) { new Notice(`Error: ${(e as Error).message}`); }
			}
		});

		this.addSettingTab(new FragranceDBSettingTab(this.app, this));
	}

	async loadLocalIndex() {
		this.localIndex = [];
		if (!this.settings.localIndexPath) return;
		const file = this.app.vault.getAbstractFileByPath(normalizePath(this.settings.localIndexPath));
		if (!(file instanceof TFile)) return;
		try {
			this.localIndex = JSON.parse(await this.app.vault.read(file));
		} catch (e) {
			new Notice("⚠️ Fragrance DB: failed to load local index.");
		}
	}

	openSearchModal() {
		if (!this.localIndex.length && !this.settings.apiKey) {
			new Notice("⚠️ No local index and no API key. Set one in Fragrance DB settings."); return;
		}
		new FragranceSearchModal(this.app, this, (r) => this.handleResult(r)).open();
	}

	async handleResult(result: FragranceResult | IndexEntry) {
		const isFull = !!(result as FragranceResult).Notes || !!(result as FragranceResult)["Season Ranking"] || !!(result as IndexEntry)._full;
		if (isFull) {
			await this.createNote((result as IndexEntry)._full ?? result as FragranceResult);
			return;
		}
		// Local-only entry — fetch full data from API if possible
		if (this.settings.apiKey && this.settings.searchMode !== "local") {
			const n = new Notice(`Fetching "${result.Name}"…`, 0);
			try {
				const res = await this.api.search(`${result.Brand} ${result.Name}`, 1);
				n.hide();
				await this.createNote(res.length ? res[0] : result as FragranceResult);
			} catch (e) {
				n.hide();
				new Notice(`API fetch failed, using local data: ${(e as Error).message}`);
				await this.createNote(result as FragranceResult);
			}
		} else {
			await this.createNote(result as FragranceResult);
		}
	}

	async createNote(frag: FragranceResult) {
		let tpl: string | undefined;
		if (this.settings.templatePath) {
			const tf = this.app.vault.getAbstractFileByPath(normalizePath(this.settings.templatePath));
			if (tf instanceof TFile) tpl = await this.app.vault.read(tf);
		}
		const content = buildFragranceNote(frag, tpl);
		const fileName = fmtName(this.settings.fileNameFormat, frag);
		const folder = normalizePath(this.settings.outputFolder);
		const filePath = normalizePath(`${folder}/${fileName}.md`);

		if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		const existing = this.app.vault.getAbstractFileByPath(filePath);
		if (existing instanceof TFile) {
			new Notice(`Note already exists: ${fileName}`);
			if (this.settings.openAfterCreate) await this.app.workspace.getLeaf(false).openFile(existing);
			return;
		}
		const file = await this.app.vault.create(filePath, content);
		new Notice(`✅ Created: ${fileName}`);
		if (this.settings.openAfterCreate) await this.app.workspace.getLeaf(false).openFile(file);
	}

	async loadSettings() { this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData()); }
	async saveSettings() { await this.saveData(this.settings); this.api = new FragellaAPI(this.settings.apiKey); }
}

// ─── Settings Tab ─────────────────────────────────────────────────────────────

class FragranceDBSettingTab extends PluginSettingTab {
	plugin: FragranceDBPlugin;
	constructor(app: App, plugin: FragranceDBPlugin) { super(app, plugin); this.plugin = plugin; }

	display() {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "Fragrance DB Settings" });

		containerEl.createEl("h3", { text: "🔍 Search" });

		new Setting(containerEl)
			.setName("Search mode")
			.setDesc("'Local → API' uses local index when available, falls back to API. 'Local only' never calls the API for search.")
			.addDropdown((d) => d
				.addOption("local-then-api", "Local (free) → API fallback")
				.addOption("local", "Local only")
				.addOption("api", "API only")
				.setValue(this.plugin.settings.searchMode)
				.onChange(async (v) => { this.plugin.settings.searchMode = v as FragranceDBSettings["searchMode"]; await this.plugin.saveSettings(); })
			);

		new Setting(containerEl)
			.setName("Local index file")
			.setDesc("Path to your JSON search index inside the vault. Use the 'Build local search index' command to create it.")
			.addText((t) => t.setPlaceholder("fragrance-index.json").setValue(this.plugin.settings.localIndexPath)
				.onChange(async (v) => { this.plugin.settings.localIndexPath = v; await this.plugin.saveSettings(); await this.plugin.loadLocalIndex(); })
			)
			.addButton((b) => b.setButtonText("Reload").onClick(async () => {
				await this.plugin.loadLocalIndex();
				new Notice(this.plugin.localIndex.length ? `✅ ${this.plugin.localIndex.length.toLocaleString()} fragrances` : "⚠️ Index not found");
			}));

		containerEl.createEl("p", {
			text: this.plugin.localIndex.length
				? `✅ Index active: ${this.plugin.localIndex.length.toLocaleString()} fragrances`
				: "⚠️ No index loaded — use the 'Build local search index' command",
		}).style.cssText = "font-size:0.82em;opacity:0.6;margin:-6px 0 10px 2px;";

		new Setting(containerEl)
			.setName("Build local index")
			.setDesc("Import a JSON dataset to enable free unlimited search.")
			.addButton((b) => b.setButtonText("Open index builder").onClick(() => new IndexBuilderModal(this.app, this.plugin).open()));

		containerEl.createEl("h3", { text: "🌐 Fragella API" });
		containerEl.createEl("p", {
			text: "Optional. Used only when creating a note from a local index result (1 API call per note created). Free tier: 20 req/month.",
		}).style.cssText = "font-size:0.83em;opacity:0.65;margin:-6px 0 10px;";

		new Setting(containerEl).setName("API key").setDesc("api.fragella.com → Developer Dashboard")
			.addText((t) => t.setPlaceholder("your-api-key").setValue(this.plugin.settings.apiKey)
				.onChange(async (v) => { this.plugin.settings.apiKey = v.trim(); await this.plugin.saveSettings(); })
			)
			.addButton((b) => b.setButtonText("Check usage").onClick(async () => {
				if (!this.plugin.settings.apiKey) { new Notice("No API key set."); return; }
				try { const u = await this.plugin.api.checkUsage(); new Notice(`Plan: ${u.plan} | Used: ${u.requests_made} | Remaining: ${u.requests_remaining} | Resets: ${u.reset}`); }
				catch (e) { new Notice(`Error: ${(e as Error).message}`); }
			}));

		containerEl.createEl("h3", { text: "📁 Output" });

		new Setting(containerEl).setName("Output folder").addText((t) =>
			t.setPlaceholder("Fragrances").setValue(this.plugin.settings.outputFolder)
				.onChange(async (v) => { this.plugin.settings.outputFolder = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl).setName("File name format").setDesc("Supports: {{brand}}, {{name}}, {{year}}")
			.addText((t) => t.setPlaceholder("{{brand}} - {{name}}").setValue(this.plugin.settings.fileNameFormat)
				.onChange(async (v) => { this.plugin.settings.fileNameFormat = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl).setName("Template file path")
			.setDesc("Optional. Path to a .md template. Variables: {{name}} {{brand}} {{year}} {{oil_type}} {{gender}} {{country}} {{price}} {{longevity}} {{sillage}} {{rating}} {{accords}} {{top_notes}} {{middle_notes}} {{base_notes}} {{all_notes}} {{best_season}} {{best_occasion}} {{season_ranking}} {{occasion_ranking}} {{image}} {{purchase_url}}")
			.addText((t) => t.setPlaceholder("Templates/Fragrance Template.md").setValue(this.plugin.settings.templatePath)
				.onChange(async (v) => { this.plugin.settings.templatePath = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl).setName("Open note after creating")
			.addToggle((tog) => tog.setValue(this.plugin.settings.openAfterCreate)
				.onChange(async (v) => { this.plugin.settings.openAfterCreate = v; await this.plugin.saveSettings(); }));
	}
}
