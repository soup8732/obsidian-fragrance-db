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
	generalNotes: string[];
	seasons: Rank[];
	occasions: Rank[];
	complete: boolean;
}

export interface SearchKey {
	name: string;
	brand: string;
	text: string;
}

const MAX_TEXT = 300;
const MAX_LIST = 40;
export const MAX_INDEX_ENTRIES = 100_000;
export const MAX_PASTE_CHARS = 8_000_000;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function clip(value: string, max = MAX_TEXT): string {
	return value
		// eslint-disable-next-line no-control-regex -- stripping control, Unicode line separator, and bidi override characters is the point.
		.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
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

function uniqueStrings(items: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const item of items) {
		const key = item.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(item);
	}
	return result;
}

function asStringList(value: unknown, maxItems = MAX_LIST): string[] {
	const source: unknown[] = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
	const seen = new Set<string>();
	const names: string[] = [];
	for (const item of source) {
		const name = typeof item === "string"
			? clip(item, 80)
			: isRecord(item)
				? asString(item.name, 80)
				: "";
		if (!name) continue;
		const key = name.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		names.push(name);
		if (names.length >= maxItems) break;
	}
	return names;
}

function collectNumberedAccords(record: Record<string, unknown>): string[] {
	const found: string[] = [];
	for (let i = 1; i <= 10; i++) {
		const val = asString(record[`mainaccord${i}`], 80);
		if (val) found.push(val);
	}
	return uniqueStrings(found);
}

function normalizeYear(value: string): string {
	return /^\d{4}\.0+$/.test(value) ? value.slice(0, 4) : value;
}

function normalizeRating(value: string): string {
	return /^\d+,\d+$/.test(value) ? value.replace(",", ".") : value;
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

function isPrivateOrLocalHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
	if (
		!host
		|| host === "localhost"
		|| host.endsWith(".localhost")
		|| host.endsWith(".local")
		|| host.endsWith(".internal")
		|| host.endsWith(".arpa")
		|| /^\d+$/.test(host)
	) {
		return true;
	}
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (ipv4) {
		const a = Number(ipv4[1]);
		const b = Number(ipv4[2]);
		if (
			a === 0
			|| a === 10
			|| a === 127
			|| (a === 169 && b === 254)
			|| (a === 172 && b >= 16 && b <= 31)
			|| (a === 192 && b === 168)
			|| (a === 100 && b >= 64 && b <= 127)
			|| a >= 224
		) {
			return true;
		}
		return false;
	}
	if (host.includes(":")) {
		if (
			host === "::"
			|| host === "::1"
			|| host.startsWith("::ffff:")
			|| /^0{0,4}(?::0{0,4})*:0{0,3}[01]$/.test(host)
		) {
			return true;
		}
		const first = host.split(":")[0] ?? "";
		if (first) {
			const group = parseInt(first, 16);
			if (!Number.isNaN(group)) {
				if ((group & 0xfe00) === 0xfc00 || (group & 0xffc0) === 0xfe80 || (group & 0xff00) === 0xff00) {
					return true;
				}
			}
		}
	}
	return false;
}

/** Public https URLs only, with no credentials, private/local hosts, or Markdown-breaking characters. */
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
	if (isPrivateOrLocalHost(url.hostname)) return "";
	if (/[\s<>"'\\()[\]`]/.test(url.href)) return "";
	return url.href;
}

function noteLayer(record: Record<string, unknown>, key: string): string[] {
	const notes = record.Notes;
	if (!isRecord(notes)) return [];
	return asStringList(notes[key]);
}

export function normalizeFragrance(raw: unknown): Fragrance | null {
	if (!isRecord(raw)) return null;
	const name = pickString(raw, ["Name", "name", "Perfume", "perfume_name", "fragrance_name"], 200);
	const brand = pickString(raw, ["Brand", "brand", "brand_name"], 200);
	if (!name || !brand) return null;

	const rawAccords = asStringList(raw["Main Accords"] ?? raw.main_accords ?? raw.accords);
	const accords = rawAccords.length ? rawAccords : collectNumberedAccords(raw);
	const accordPercents: Record<string, string> = {};
	const percents = raw["Main Accords Percentage"] ?? raw.accordPercents;
	if (isRecord(percents)) {
		const lowered = new Map<string, string>();
		for (const [k, v] of Object.entries(percents)) {
			const val = asString(v, 20);
			if (val) lowered.set(clip(k, 80).toLowerCase(), val);
		}
		for (const accord of accords) {
			if (FORBIDDEN_KEYS.has(accord)) continue;
			const direct = Object.prototype.hasOwnProperty.call(percents, accord) ? asString(percents[accord], 20) : "";
			const percent = direct || lowered.get(accord.toLowerCase()) || "";
			if (percent) accordPercents[accord] = percent;
		}
	}

	const topNotes = noteLayer(raw, "Top");
	const middleNotes = noteLayer(raw, "Middle");
	const baseNotes = noteLayer(raw, "Base");
	const resolvedTop = topNotes.length
		? topNotes
		: asStringList(raw.topNotes ?? raw["Top Notes"] ?? raw.top_notes ?? raw.Top);
	const resolvedMiddle = middleNotes.length
		? middleNotes
		: asStringList(raw.middleNotes ?? raw["Middle Notes"] ?? raw.middle_notes ?? raw.Middle);
	const resolvedBase = baseNotes.length
		? baseNotes
		: asStringList(raw.baseNotes ?? raw["Base Notes"] ?? raw.base_notes ?? raw.Base);
	const hasPyramid = resolvedTop.length > 0 || resolvedMiddle.length > 0 || resolvedBase.length > 0;
	const resolvedGeneral = hasPyramid
		? []
		: asStringList(raw["General Notes"] ?? raw.generalNotes ?? raw.general_notes);

	const seasons = asRankings(raw["Season Ranking"]);
	const occasions = asRankings(raw["Occasion Ranking"]);
	const resolvedSeasons = seasons.length ? seasons : asRankings(raw.seasons);
	const resolvedOccasions = occasions.length ? occasions : asRankings(raw.occasions);
	const longevity = pickString(raw, ["Longevity", "longevity"], 40);
	const sillage = pickString(raw, ["Sillage", "sillage"], 40);

	return {
		name,
		brand,
		year: normalizeYear(pickString(raw, ["Year", "year", "Release Year", "release_year"], 20)),
		gender: pickString(raw, ["Gender", "gender"], 40),
		oilType: pickString(raw, ["OilType", "oilType", "oil_type", "Concentration", "concentration"], 40),
		country: pickString(raw, ["Country", "country"], 80),
		price: pickString(raw, ["Price", "price"], 40),
		priceValue: pickString(raw, ["Price Value", "priceValue", "price_value"], 40),
		longevity,
		sillage,
		popularity: pickString(raw, ["Popularity", "popularity"], 40),
		confidence: pickString(raw, ["Confidence", "confidence"], 40),
		rating: normalizeRating(pickString(raw, ["rating", "Rating", "Rating Value", "rating_value"], 20)),
		imageUrl: httpsUrl(raw["Image URL"] ?? raw.image_url ?? raw.imageUrl),
		purchaseUrl: httpsUrl(raw["Purchase URL"] ?? raw.purchase_url ?? raw.purchaseUrl),
		accords,
		accordPercents,
		topNotes: resolvedTop,
		middleNotes: resolvedMiddle,
		baseNotes: resolvedBase,
		generalNotes: resolvedGeneral,
		seasons: resolvedSeasons,
		occasions: resolvedOccasions,
		complete: resolvedSeasons.length > 0 || resolvedOccasions.length > 0 || longevity.length > 0 || sillage.length > 0,
	};
}

/** Serialize an index compactly by omitting empty fields that `normalizeFragrance` reconstructs. */
export function serializeIndex(index: Fragrance[]): string {
	const compact = index.map((frag) => {
		const row: Record<string, unknown> = { name: frag.name, brand: frag.brand };
		if (frag.year) row.year = frag.year;
		if (frag.gender) row.gender = frag.gender;
		if (frag.oilType) row.oilType = frag.oilType;
		if (frag.country) row.country = frag.country;
		if (frag.price) row.price = frag.price;
		if (frag.priceValue) row.priceValue = frag.priceValue;
		if (frag.longevity) row.longevity = frag.longevity;
		if (frag.sillage) row.sillage = frag.sillage;
		if (frag.popularity) row.popularity = frag.popularity;
		if (frag.confidence) row.confidence = frag.confidence;
		if (frag.rating) row.rating = frag.rating;
		if (frag.imageUrl) row.imageUrl = frag.imageUrl;
		if (frag.purchaseUrl) row.purchaseUrl = frag.purchaseUrl;
		if (frag.accords.length) row.accords = frag.accords;
		if (Object.keys(frag.accordPercents).length) row.accordPercents = frag.accordPercents;
		if (frag.topNotes.length) row.topNotes = frag.topNotes;
		if (frag.middleNotes.length) row.middleNotes = frag.middleNotes;
		if (frag.baseNotes.length) row.baseNotes = frag.baseNotes;
		if (frag.generalNotes.length) row.generalNotes = frag.generalNotes;
		if (frag.seasons.length) row.seasons = frag.seasons;
		if (frag.occasions.length) row.occasions = frag.occasions;
		return row;
	});
	return JSON.stringify(compact);
}

/** Fill fields missing from `primary` (usually an API result) with values from `fallback` (usually the local row). */
export function mergeFragrance(primary: Fragrance, fallback: Fragrance): Fragrance {
	const text = (a: string, b: string) => a || b;
	const list = <T>(a: T[], b: T[]) => (a.length ? a : b);
	const topNotes = list(primary.topNotes, fallback.topNotes);
	const middleNotes = list(primary.middleNotes, fallback.middleNotes);
	const baseNotes = list(primary.baseNotes, fallback.baseNotes);
	const hasPyramid = topNotes.length > 0 || middleNotes.length > 0 || baseNotes.length > 0;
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
		topNotes,
		middleNotes,
		baseNotes,
		generalNotes: hasPyramid ? [] : list(primary.generalNotes, fallback.generalNotes),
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
export function buildSearchKeys(index: Fragrance[]): SearchKey[] {
	return index.map((entry) => {
		const name = searchKey(entry.name);
		const brand = searchKey(entry.brand);
		const text = brand && name ? `${brand}${name.slice(1)}` : name || brand;
		return { name, brand, text };
	});
}

/**
 * Rank local fragrances by exact/prefix/token match, trigram recall, and brevity.
 * Keys must come from `buildSearchKeys`.
 */
export function localSearch(index: Fragrance[], keys: SearchKey[], query: string, limit = 12): Fragrance[] {
	const q = searchKey(query);
	const core = q.trim();
	if (core.length < 2) return [];
	const prefix = ` ${core}`;
	const tokens = core.split(" ");
	const tokenWords = tokens.map((token) => ` ${token} `);
	const tokenPrefixes = tokens.map((token) => ` ${token}`);
	const grams = new Set<string>();
	for (let i = 0; i < q.length - 2; i++) grams.add(q.slice(i, i + 3));
	const gramList = [...grams];

	const scored: { entry: Fragrance; score: number }[] = [];
	for (let i = 0; i < index.length; i++) {
		const key = keys[i];
		const entry = index[i];
		if (!key || !key.text || !entry) continue;
		const { name, brand, text } = key;

		let matchBonus = 0;
		if (name === q || text === q || (name && brand && `${name}${brand.slice(1)}` === q)) {
			matchBonus = 4;
		} else if (name.startsWith(prefix) || text.startsWith(prefix)) {
			matchBonus = 2.6;
		} else if (brand === q) {
			matchBonus = 2.4;
		} else if (text.includes(q)) {
			matchBonus = 2.1;
		} else if (text.includes(core)) {
			matchBonus = 1.6;
		} else if (tokens.length > 1 && tokenPrefixes.every((part) => text.includes(part))) {
			matchBonus = tokenWords.every((word) => text.includes(word)) ? 1.9 : 1.3;
		}

		let hits = 0;
		for (const gram of gramList) if (text.includes(gram)) hits++;
		const recall = gramList.length ? hits / gramList.length : 0;
		if (matchBonus === 0 && recall < 0.35) continue;

		const candidateLen = Math.max(core.length, text.length - 2);
		const brevity = core.length / candidateLen;
		const score = matchBonus + recall + brevity * 0.5;
		scored.push({ entry, score });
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
	if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return value;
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

function allNotesOf(frag: Fragrance): string[] {
	return uniqueStrings([...frag.topNotes, ...frag.middleNotes, ...frag.baseNotes, ...frag.generalNotes]);
}

/** Raw (unescaped) values for every text token. */
function rawTemplateValues(frag: Fragrance): Record<string, string> {
	const allNotes = allNotesOf(frag);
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
		"{{all_notes_list}}": yamlList(allNotesOf(frag)),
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
	return text.replace(/\{\{[a-z_]+\}\}/g, (token) => (
		Object.prototype.hasOwnProperty.call(vars, token) ? (vars[token] ?? token) : token
	));
}

export function renderTemplate(template: string, frag: Fragrance): string {
	const clean = template.startsWith("\uFEFF") ? template.slice(1) : template;
	const match = FRONTMATTER.exec(clean);
	const head = match ? match[0] : "";
	const body = clean.slice(head.length);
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
	const allNotes = allNotesOf(frag);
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

	if (frag.topNotes.length || frag.middleNotes.length || frag.baseNotes.length || frag.generalNotes.length) {
		body.push("## Note pyramid");
		body.push("| Layer | Notes |");
		body.push("| --- | --- |");
		if (frag.topNotes.length) body.push(`| Top | ${frag.topNotes.map(tableCell).join(", ")} |`);
		if (frag.middleNotes.length) body.push(`| Middle | ${frag.middleNotes.map(tableCell).join(", ")} |`);
		if (frag.baseNotes.length) body.push(`| Base | ${frag.baseNotes.map(tableCell).join(", ")} |`);
		if (frag.generalNotes.length) body.push(`| Notes | ${frag.generalNotes.map(tableCell).join(", ")} |`);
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
			const seasonMax = Math.max(3, ...seasons.map((season) => season.score));
			body.push("**Seasons**");
			for (const season of seasons) body.push(`- ${markdownText(capitalize(season.name))}: ${bar(season.score, seasonMax)} *(${season.score.toFixed(2)})*`);
			body.push("");
		}
		if (occasions.length) {
			const occasionMax = Math.max(3, ...occasions.map((occasion) => occasion.score));
			body.push("**Occasions**");
			for (const occasion of occasions) body.push(`- ${markdownText(capitalize(occasion.name))}: ${bar(occasion.score, occasionMax)} *(${occasion.score.toFixed(2)})*`);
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
		// eslint-disable-next-line no-control-regex -- stripping control characters from user filename formats.
		.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, " ")
		.replace(/[\\/:*?"<>|#^[\]]/g, "-")
		.replace(/\s+/g, " ")
		.replace(/^[.\s]+/, "")
		.replace(/[.\s]+$/, "")
		.slice(0, 120)
		.replace(/[.\s]+$/, "");
	if (!cleaned || cleaned === "." || cleaned === "..") return "Untitled fragrance";
	if (WINDOWS_RESERVED.test(cleaned)) return `_${cleaned}`;
	return cleaned;
}
