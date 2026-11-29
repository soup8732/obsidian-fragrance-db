export interface Rank {
	name: string;
	score: number;
}

/**
 * Normalized fragrance. `complete` is true when the record carries details that
 * only a full source (such as Fragella) provides: seasons, occasions, longevity or sillage.
 */
export interface Fragrance {
	name: string;
	brand: string;
	year: string;
	gender: string;
	oilType: string;
	country: string;
	price: string;
	priceValue: string;
	longevity: string;
	sillage: string;
	popularity: string;
	confidence: string;
	rating: string;
	imageUrl: string;
	purchaseUrl: string;
	accords: string[];
	accordPercents: Record<string, string>;
	topNotes: string[];
	middleNotes: string[];
	baseNotes: string[];
	seasons: Rank[];
	occasions: Rank[];
	complete: boolean;
}

const MAX_TEXT = 300;
const MAX_LIST = 40;
export const MAX_INDEX_ENTRIES = 100_000;
export const MAX_PASTE_CHARS = 8_000_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function clip(value: string, max = MAX_TEXT): string {
	// eslint-disable-next-line no-control-regex -- stripping control characters is the point.
	return value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function asString(value: unknown, max = MAX_TEXT): string {
	if (typeof value === "string") return clip(value, max);
	if (typeof value === "number" && Number.isFinite(value)) return clip(String(value), max);
	return "";
}

function pickString(record: Record<string, unknown>, keys: string[], max = MAX_TEXT): string {
	for (const key of keys) {
		const value = asString(record[key], max);
		if (value) return value;
	}
	return "";
}

function asStringList(value: unknown, maxItems = MAX_LIST): string[] {
	const source: unknown[] = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
	const names: string[] = [];
	for (const item of source) {
		const name = typeof item === "string"
			? clip(item, 80)
			: isRecord(item)
				? asString(item.name, 80)
				: "";
		if (name) names.push(name);
		if (names.length >= maxItems) break;
	}
	return names;
}

function asRankings(value: unknown): Rank[] {
	if (!Array.isArray(value)) return [];
	const ranks: Rank[] = [];
	for (const item of value) {
		if (!isRecord(item)) continue;
		const name = asString(item.name, 80);
		const score = item.score;
		if (!name || typeof score !== "number" || !Number.isFinite(score)) continue;
		ranks.push({ name, score });
		if (ranks.length >= 12) break;
	}
	return ranks;
}

/** https URLs only, with no credentials and no characters that break Markdown. */
export function httpsUrl(value: unknown): string {
	const raw = asString(value, 2000);
	if (!raw) return "";
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return "";
	}
	if (url.protocol !== "https:" || url.username || url.password) return "";
	if (/[\s<>"'\\()]/.test(url.href)) return "";
	return url.href;
}

function noteLayer(record: Record<string, unknown>, key: string): string[] {
	const notes = record.Notes;
	if (!isRecord(notes)) return [];
	return asStringList(notes[key]);
}

export function normalizeFragrance(raw: unknown): Fragrance | null {
	if (!isRecord(raw)) return null;
	const name = pickString(raw, ["Name", "name", "perfume_name", "fragrance_name"], 200);
	const brand = pickString(raw, ["Brand", "brand", "brand_name"], 200);
	if (!name || !brand) return null;

	const accords = asStringList(raw["Main Accords"] ?? raw.main_accords ?? raw.accords);
	const accordPercents: Record<string, string> = {};
	const percents = raw["Main Accords Percentage"] ?? raw.accordPercents;
	if (isRecord(percents)) {
		for (const accord of accords) {
			const percent = asString(percents[accord], 20);
			if (percent) accordPercents[accord] = percent;
		}
	}

	const topNotes = noteLayer(raw, "Top");
	const middleNotes = noteLayer(raw, "Middle");
	const baseNotes = noteLayer(raw, "Base");
	const generalNotes = asStringList(raw["General Notes"]);
	const storedTop = asStringList(raw.topNotes);
	const seasons = asRankings(raw["Season Ranking"]);
	const occasions = asRankings(raw["Occasion Ranking"]);
	const resolvedTop = topNotes.length ? topNotes : storedTop.length ? storedTop : generalNotes;
	const resolvedMiddle = middleNotes.length ? middleNotes : asStringList(raw.middleNotes);
	const resolvedBase = baseNotes.length ? baseNotes : asStringList(raw.baseNotes);
	const resolvedSeasons = seasons.length ? seasons : asRankings(raw.seasons);
	const resolvedOccasions = occasions.length ? occasions : asRankings(raw.occasions);
	const longevity = pickString(raw, ["Longevity", "longevity"], 40);
	const sillage = pickString(raw, ["Sillage", "sillage"], 40);

	return {
		name,
		brand,
		year: pickString(raw, ["Year", "year", "release_year"], 20),
		gender: pickString(raw, ["Gender", "gender"], 40),
		oilType: pickString(raw, ["OilType", "oilType", "oil_type", "concentration"], 40),
		country: pickString(raw, ["Country", "country"], 80),
		price: pickString(raw, ["Price", "price"], 40),
		priceValue: pickString(raw, ["Price Value", "priceValue", "price_value"], 40),
		longevity,
		sillage,
		popularity: pickString(raw, ["Popularity", "popularity"], 40),
		confidence: pickString(raw, ["Confidence", "confidence"], 40),
		rating: pickString(raw, ["rating", "Rating"], 20),
		imageUrl: httpsUrl(raw["Image URL"] ?? raw.image_url ?? raw.imageUrl),
		purchaseUrl: httpsUrl(raw["Purchase URL"] ?? raw.purchase_url ?? raw.purchaseUrl),
		accords,
		accordPercents,
		topNotes: resolvedTop,
		middleNotes: resolvedMiddle,
		baseNotes: resolvedBase,
		seasons: resolvedSeasons,
		occasions: resolvedOccasions,
		complete: resolvedSeasons.length > 0 || resolvedOccasions.length > 0 || longevity.length > 0 || sillage.length > 0,
	};
}

/** Fill fields missing from `primary` (usually an API result) with values from `fallback` (usually the local row). */
export function mergeFragrance(primary: Fragrance, fallback: Fragrance): Fragrance {
	const text = (a: string, b: string) => a || b;
	const list = <T>(a: T[], b: T[]) => (a.length ? a : b);
	return {
		name: text(primary.name, fallback.name),
		brand: text(primary.brand, fallback.brand),
		year: text(primary.year, fallback.year),
		gender: text(primary.gender, fallback.gender),
		oilType: text(primary.oilType, fallback.oilType),
		country: text(primary.country, fallback.country),
		price: text(primary.price, fallback.price),
		priceValue: text(primary.priceValue, fallback.priceValue),
		longevity: text(primary.longevity, fallback.longevity),
		sillage: text(primary.sillage, fallback.sillage),
		popularity: text(primary.popularity, fallback.popularity),
		confidence: text(primary.confidence, fallback.confidence),
		rating: text(primary.rating, fallback.rating),
		imageUrl: text(primary.imageUrl, fallback.imageUrl),
		purchaseUrl: text(primary.purchaseUrl, fallback.purchaseUrl),
		accords: list(primary.accords, fallback.accords),
		accordPercents: Object.keys(primary.accordPercents).length ? primary.accordPercents : fallback.accordPercents,
		topNotes: list(primary.topNotes, fallback.topNotes),
		middleNotes: list(primary.middleNotes, fallback.middleNotes),
		baseNotes: list(primary.baseNotes, fallback.baseNotes),
		seasons: list(primary.seasons, fallback.seasons),
		occasions: list(primary.occasions, fallback.occasions),
		complete: primary.complete || fallback.complete,
	};
}

/** Normalize a parsed JSON value into an index. Throws on a non-array. */
export function normalizeIndex(parsed: unknown): Fragrance[] {
	if (!Array.isArray(parsed)) throw new Error("Expected a JSON array of fragrances.");
	const index: Fragrance[] = [];
	for (const item of parsed) {
		const frag = normalizeFragrance(item);
		if (frag) index.push(frag);
		if (index.length >= MAX_INDEX_ENTRIES) break;
	}
	return index;
}

/**
 * Parse raw JSON into an index. The paste limit only applies to pasted text;
 * vault files are size-checked by the caller.
 */
export function parseIndex(raw: string, options: { pasted: boolean }): Fragrance[] {
	if (options.pasted && raw.length > MAX_PASTE_CHARS) {
		throw new Error("That JSON is larger than 8 MB. Put the file in your vault and enter its path instead.");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error("That isn't valid JSON.");
	}
	const index = normalizeIndex(parsed);
	if (!index.length) throw new Error("No fragrances with a name and brand were found.");
	return index;
}

/** Lowercase, strip accents and punctuation, and pad with spaces so word boundaries form trigrams. */
export function searchKey(value: string): string {
	const core = value
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
	return core ? ` ${core} ` : "";
}

/** Precompute one search key per index row. */
export function buildSearchKeys(index: Fragrance[]): string[] {
	return index.map((entry) => searchKey(`${entry.name} ${entry.brand}`));
}

/** Substring match first, then trigram overlap. Keys must come from `buildSearchKeys`. */
export function localSearch(index: Fragrance[], keys: string[], query: string, limit = 12): Fragrance[] {
	const q = searchKey(query);
	const core = q.trim();
	if (core.length < 2) return [];
	const grams = new Set<string>();
	for (let i = 0; i < q.length - 2; i++) grams.add(q.slice(i, i + 3));
	const gramList = [...grams];
	const scored: { entry: Fragrance; score: number }[] = [];
	for (let i = 0; i < index.length; i++) {
		const key = keys[i];
		const entry = index[i];
		if (!key || !entry) continue;
		let hits = 0;
		for (const gram of gramList) if (key.includes(gram)) hits++;
		const fuzzy = gramList.length ? hits / gramList.length : 0;
		const exact = key.includes(core) ? 1 : 0;
		const score = exact + fuzzy;
		if (exact || fuzzy >= 0.3) scored.push({ entry, score });
	}
	return scored
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((item) => item.entry);
}

/** A vault-relative path with no absolute prefix and no parent segments. */
export function vaultRelativePath(input: string): string | null {
	const trimmed = input.trim().replace(/\\/g, "/");
	if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("~") || /^[A-Za-z]:/.test(trimmed)) return null;
	const parts = trimmed.split("/").filter((part) => part.length > 0 && part !== ".");
	if (parts.length === 0 || parts.some((part) => part === "..")) return null;
	return parts.join("/");
}

function yamlQuote(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function yamlScalar(value: string): string {
	if (/^-?\d+(\.\d+)?$/.test(value)) return value;
	return yamlQuote(value);
}

function yamlList(items: string[]): string {
	return `[${items.map(yamlQuote).join(", ")}]`;
}

/** Escape text so it renders literally in a Markdown body (no links, embeds, tags, HTML or formatting). */
export function markdownText(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/[[\]()*_`#|<>!$~=]/g, "\\$&");
}

function tableCell(value: string): string {
	// markdownText already escapes `|`, which is the only extra character a table cell needs.
	return markdownText(value);
}

function capitalize(value: string): string {
	if (!value) return "";
	return value.charAt(0).toUpperCase() + value.slice(1);
}

function bar(score: number, max: number): string {
	const filled = Math.max(0, Math.min(5, Math.round((score / max) * 5)));
	return "█".repeat(filled) + "░".repeat(5 - filled);
}

function yamlTemplateValue(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

function sortedRanks(ranks: Rank[]): Rank[] {
	return [...ranks].sort((a, b) => b.score - a.score);
}

function rankingText(ranks: Rank[]): string {
	return ranks.map((rank) => `${capitalize(rank.name)} (${rank.score.toFixed(2)})`).join(", ");
}

/** Raw (unescaped) values for every text token. */
function rawTemplateValues(frag: Fragrance): Record<string, string> {
	const allNotes = [...frag.topNotes, ...frag.middleNotes, ...frag.baseNotes];
	const seasons = sortedRanks(frag.seasons);
	const occasions = sortedRanks(frag.occasions);
	return {
		"{{name}}": frag.name,
		"{{brand}}": frag.brand,
		"{{year}}": frag.year,
		"{{gender}}": frag.gender,
		"{{oil_type}}": frag.oilType,
		"{{country}}": frag.country,
		"{{price}}": frag.price,
		"{{price_value}}": frag.priceValue,
		"{{longevity}}": frag.longevity,
		"{{sillage}}": frag.sillage,
		"{{rating}}": frag.rating,
		"{{popularity}}": frag.popularity,
		"{{confidence}}": frag.confidence,
		"{{accords}}": frag.accords.join(", "),
		"{{top_notes}}": frag.topNotes.join(", "),
		"{{middle_notes}}": frag.middleNotes.join(", "),
		"{{base_notes}}": frag.baseNotes.join(", "),
		"{{all_notes}}": allNotes.join(", "),
		"{{best_season}}": seasons[0]?.name ?? "",
		"{{best_occasion}}": occasions[0]?.name ?? "",
		"{{season_ranking}}": rankingText(seasons),
		"{{occasion_ranking}}": rankingText(occasions),
	};
}

/** List tokens render as YAML flow sequences, for frontmatter such as `accords: {{accords_list}}`. */
function listTemplateValues(frag: Fragrance): Record<string, string> {
	return {
		"{{accords_list}}": yamlList(frag.accords),
		"{{top_notes_list}}": yamlList(frag.topNotes),
		"{{middle_notes_list}}": yamlList(frag.middleNotes),
		"{{base_notes_list}}": yamlList(frag.baseNotes),
		"{{all_notes_list}}": yamlList([...frag.topNotes, ...frag.middleNotes, ...frag.baseNotes]),
	};
}

/** URLs are already validated by `httpsUrl` and contain no Markdown-breaking characters. */
function urlTemplateValues(frag: Fragrance): Record<string, string> {
	return { "{{image}}": frag.imageUrl, "{{purchase_url}}": frag.purchaseUrl };
}

/** Values for tokens inside frontmatter: escaped for double-quoted YAML strings. */
export function frontmatterVars(frag: Fragrance): Record<string, string> {
	const text = Object.fromEntries(Object.entries(rawTemplateValues(frag)).map(([key, value]) => [key, yamlTemplateValue(value)]));
	return { ...text, ...urlTemplateValues(frag), ...listTemplateValues(frag) };
}

/** Values for tokens in the note body: escaped so data renders as plain text. */
export function bodyVars(frag: Fragrance): Record<string, string> {
	const raw = rawTemplateValues(frag);
	const text = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, markdownText(value.replace(/\r?\n/g, " "))]));
	const lists = Object.fromEntries(Object.keys(listTemplateValues(frag)).map((key) => {
		const plain = key.replace("_list}}", "}}");
		return [key, text[plain] ?? ""];
	}));
	return { ...text, ...urlTemplateValues(frag), ...lists };
}

const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

function fill(text: string, vars: Record<string, string>): string {
	return text.replace(/\{\{[a-z_]+\}\}/g, (token) => vars[token] ?? token);
}

export function renderTemplate(template: string, frag: Fragrance): string {
	const match = FRONTMATTER.exec(template);
	const head = match ? match[0] : "";
	const body = template.slice(head.length);
	return fill(head, frontmatterVars(frag)) + fill(body, bodyVars(frag));
}

function priceText(price: string): string {
	if (!price) return "—";
	const cell = tableCell(price);
	return /^\d+(\.\d+)?$/.test(price) ? `\\$${cell}` : cell;
}

export function buildDefaultNote(frag: Fragrance): string {
	const seasons = sortedRanks(frag.seasons);
	const occasions = sortedRanks(frag.occasions);
	const allNotes = [...frag.topNotes, ...frag.middleNotes, ...frag.baseNotes];
	const frontmatter = [
		"---",
		`name: ${yamlQuote(frag.name)}`,
		`brand: ${yamlQuote(frag.brand)}`,
		`year: ${yamlScalar(frag.year)}`,
		`gender: ${yamlQuote(frag.gender)}`,
		`oil_type: ${yamlQuote(frag.oilType)}`,
		`country: ${yamlQuote(frag.country)}`,
		`price: ${yamlScalar(frag.price)}`,
		`price_value: ${yamlQuote(frag.priceValue)}`,
		`longevity: ${yamlQuote(frag.longevity)}`,
		`sillage: ${yamlQuote(frag.sillage)}`,
		`rating: ${yamlScalar(frag.rating)}`,
		`popularity: ${yamlQuote(frag.popularity)}`,
		`confidence: ${yamlQuote(frag.confidence)}`,
		`accords: ${yamlList(frag.accords)}`,
		`top_notes: ${yamlList(frag.topNotes)}`,
		`middle_notes: ${yamlList(frag.middleNotes)}`,
		`base_notes: ${yamlList(frag.baseNotes)}`,
		`all_notes: ${yamlList(allNotes)}`,
		`best_season: ${yamlQuote(seasons[0]?.name ?? "")}`,
		`best_occasion: ${yamlQuote(occasions[0]?.name ?? "")}`,
		`image: ${yamlQuote(frag.imageUrl)}`,
		`purchase_url: ${yamlQuote(frag.purchaseUrl)}`,
		"status: \"wishlist\"",
		"owned: false",
		"tried: false",
		"my_rating:",
		"tags: [fragrance]",
		"---",
	].join("\n");

	const body: string[] = [];
	if (frag.imageUrl) body.push(`![${markdownText(frag.name)}](${frag.imageUrl})\n`);
	body.push(`# ${markdownText(frag.name)}`);
	const subtitle = [frag.year, frag.oilType, frag.gender, frag.country].filter(Boolean).map(markdownText);
	body.push([`**${markdownText(frag.brand)}**`, ...subtitle].join(" · ") + "\n");

	if (frag.accords.length) {
		body.push("## Accords");
		body.push(frag.accords.map((accord) => {
			const percent = frag.accordPercents[accord];
			const code = "`" + accord.replace(/[`\n\r]/g, " ") + "`";
			return percent ? `${code} *(${markdownText(percent)})*` : code;
		}).join("  "));
		body.push("");
	}

	if (frag.topNotes.length || frag.middleNotes.length || frag.baseNotes.length) {
		body.push("## Note pyramid");
		body.push("| Layer | Notes |");
		body.push("| --- | --- |");
		if (frag.topNotes.length) body.push(`| Top | ${frag.topNotes.map(tableCell).join(", ")} |`);
		if (frag.middleNotes.length) body.push(`| Middle | ${frag.middleNotes.map(tableCell).join(", ")} |`);
		if (frag.baseNotes.length) body.push(`| Base | ${frag.baseNotes.map(tableCell).join(", ")} |`);
		body.push("");
	}

	body.push("## Performance");
	body.push("| Attribute | Value |");
	body.push("| --- | --- |");
	body.push(`| Longevity | ${tableCell(frag.longevity) || "—"} |`);
	body.push(`| Sillage | ${tableCell(frag.sillage) || "—"} |`);
	body.push(`| Rating | ${frag.rating ? `${tableCell(frag.rating)} / 5` : "—"} |`);
	body.push(`| Popularity | ${tableCell(frag.popularity) || "—"} |`);
	body.push(`| Price | ${priceText(frag.price)} |`);
	body.push(`| Value | ${tableCell(frag.priceValue) || "—"} |`);
	body.push(`| Country | ${tableCell(frag.country) || "—"} |`);
	body.push("");

	if (seasons.length || occasions.length) {
		body.push("## When to wear");
		if (seasons.length) {
			body.push("**Seasons**");
			for (const season of seasons) body.push(`- ${markdownText(capitalize(season.name))}: ${bar(season.score, 3)} *(${season.score.toFixed(2)})*`);
			body.push("");
		}
		if (occasions.length) {
			body.push("**Occasions**");
			for (const occasion of occasions) body.push(`- ${markdownText(capitalize(occasion.name))}: ${bar(occasion.score, 3)} *(${occasion.score.toFixed(2)})*`);
			body.push("");
		}
	}

	body.push("## My notes");
	body.push("**Date tried:**\n**Where tried:**\n**My rating:**\n");
	body.push("*(write your impressions here)*\n");
	if (frag.purchaseUrl) {
		body.push("---");
		body.push(`[Purchase](${frag.purchaseUrl})`);
	}

	return frontmatter + "\n" + body.join("\n");
}

export function buildFragranceNote(frag: Fragrance, template?: string): string {
	return template ? renderTemplate(template, frag) : buildDefaultNote(frag);
}

export function formatFileName(format: string, frag: Fragrance): string {
	const raw = format.replace(/\{\{(brand|name|year)\}\}/g, (token) => {
		if (token === "{{brand}}") return frag.brand || "Unknown";
		if (token === "{{name}}") return frag.name;
		return frag.year;
	});
	const cleaned = raw
		.replace(/[\\/:*?"<>|#^[\]\n\r]/g, "-")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+/, "")
		.slice(0, 120)
		.trim();
	if (!cleaned || cleaned === "." || cleaned === "..") return "Untitled fragrance";
	return cleaned;
}
