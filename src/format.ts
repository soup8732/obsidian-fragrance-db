export interface Rank {
	name: string;
	score: number;
}

/** Normalized fragrance. `complete` is false for lean local-index rows. */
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

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function clip(value: string, max = MAX_TEXT): string {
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
	const source = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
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
	const percents = raw["Main Accords Percentage"];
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
	if (!Object.keys(accordPercents).length && isRecord(raw.accordPercents)) {
		for (const accord of accords) {
			const percent = asString(raw.accordPercents[accord], 20);
			if (percent) accordPercents[accord] = percent;
		}
	}

	return {
		name,
		brand,
		year: pickString(raw, ["Year", "year", "release_year"], 20),
		gender: pickString(raw, ["Gender", "gender"], 40),
		oilType: pickString(raw, ["OilType", "oilType", "oil_type", "concentration"], 40),
		country: pickString(raw, ["Country", "country"], 80),
		price: pickString(raw, ["Price", "price"], 40),
		priceValue: pickString(raw, ["Price Value", "priceValue", "price_value"], 40),
		longevity: pickString(raw, ["Longevity", "longevity"], 40),
		sillage: pickString(raw, ["Sillage", "sillage"], 40),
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
		complete: resolvedTop.length > 0 || resolvedMiddle.length > 0 || resolvedBase.length > 0 || resolvedSeasons.length > 0,
	};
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

function markdownText(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/[[\]()*_`#|<>]/g, "\\$&");
}

function tableCell(value: string): string {
	return markdownText(value).replace(/\|/g, "\\|");
}

function capitalize(value: string): string {
	if (!value) return "";
	return value.charAt(0).toUpperCase() + value.slice(1);
}

function bar(score: number, max: number): string {
	const filled = Math.max(0, Math.min(5, Math.round((score / max) * 5)));
	return "█".repeat(filled) + "░".repeat(5 - filled);
}

function templateValue(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

export function templateVars(frag: Fragrance): Record<string, string> {
	const allNotes = [...frag.topNotes, ...frag.middleNotes, ...frag.baseNotes];
	const seasons = [...frag.seasons].sort((a, b) => b.score - a.score);
	const occasions = [...frag.occasions].sort((a, b) => b.score - a.score);
	const raw: Record<string, string> = {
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
		"{{image}}": frag.imageUrl,
		"{{purchase_url}}": frag.purchaseUrl,
		"{{best_season}}": seasons[0]?.name ?? "",
		"{{best_occasion}}": occasions[0]?.name ?? "",
		"{{season_ranking}}": seasons.map((season) => `${capitalize(season.name)} (${season.score.toFixed(2)})`).join(", "),
		"{{occasion_ranking}}": occasions.map((occasion) => `${capitalize(occasion.name)} (${occasion.score.toFixed(2)})`).join(", "),
	};
	return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, templateValue(value)]));
}

export function renderTemplate(template: string, frag: Fragrance): string {
	const vars = templateVars(frag);
	return template.replace(/\{\{[a-z_]+\}\}/g, (token) => vars[token] ?? token);
}

export function buildDefaultNote(frag: Fragrance): string {
	const seasons = [...frag.seasons].sort((a, b) => b.score - a.score);
	const occasions = [...frag.occasions].sort((a, b) => b.score - a.score);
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
		"tags: [fragrance]",
		"---",
	].join("\n");

	const body: string[] = [];
	if (frag.imageUrl) body.push(`![${markdownText(frag.name)}](${frag.imageUrl})\n`);
	body.push(`# ${markdownText(frag.name)}`);
	body.push(`**${markdownText(frag.brand)}** · ${markdownText(frag.year)} · ${markdownText(frag.oilType)} · ${markdownText(frag.gender)}\n`);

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
		body.push("## Note Pyramid");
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
	body.push(`| Rating | ${tableCell(frag.rating) || "—"} / 5 |`);
	body.push(`| Popularity | ${tableCell(frag.popularity) || "—"} |`);
	body.push(`| Price | ${frag.price ? "$" + tableCell(frag.price) : "—"} |`);
	body.push(`| Value | ${tableCell(frag.priceValue) || "—"} |`);
	body.push(`| Country | ${tableCell(frag.country) || "—"} |`);
	body.push("");

	if (seasons.length) {
		body.push("## When to Wear");
		body.push("**Seasons**");
		for (const season of seasons) body.push(`- ${markdownText(capitalize(season.name))}: ${bar(season.score, 3)} *(${season.score.toFixed(2)})*`);
		body.push("");
		if (occasions.length) {
			body.push("**Occasions**");
			for (const occasion of occasions) body.push(`- ${markdownText(capitalize(occasion.name))}: ${bar(occasion.score, 3)} *(${occasion.score.toFixed(2)})*`);
			body.push("");
		}
	}

	body.push("## My Notes");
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
