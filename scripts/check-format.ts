import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
	buildDefaultNote,
	buildSearchKeys,
	clip,
	formatFileName,
	httpsUrl,
	localSearch,
	markdownText,
	MAX_PASTE_CHARS,
	mergeFragrance,
	normalizeFragellaSimilar,
	normalizeFragrance,
	normalizeIndex,
	normalizeOpenBeautyFactsProduct,
	normalizeRapidApiDupes,
	normalizeRapidApiPerfume,
	normalizeScentoMatch,
	normalizeScentoNeighbours,
	normalizeScentoPortrait,
	parseIndex,
	renderTemplate,
	serializeIndex,
	vaultRelativePath,
} from "../src/format.ts";

const hostile = normalizeFragrance({
	Name: "Sauvage\n\"]] ![[secret]]",
	Brand: "Dior <script>",
	Year: "2015",
	"Image URL": "javascript:alert(1)",
	"Purchase URL": "https://user:pass@example.com/buy",
	"Main Accords": ["woody", "a\"b"],
	Notes: { Top: [{ name: "bergamot" }] },
	"Season Ranking": [{ name: "summer", score: 2.5 }, { name: "bad", score: "nope" }],
});

assert.ok(hostile);
assert.equal(hostile.imageUrl, "");
assert.equal(hostile.purchaseUrl, "");
assert.equal(hostile.complete, true);
assert.equal(hostile.seasons.length, 1);
assert.equal(httpsUrl("http://example.com/a.png"), "");
assert.equal(httpsUrl("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png");
// Block private/loopback/link-local hosts and Markdown-breaking URL characters.
assert.equal(httpsUrl("https://localhost/a.png"), "");
assert.equal(httpsUrl("https://sub.localhost/a.png"), "");
assert.equal(httpsUrl("https://printer.local/a.png"), "");
assert.equal(httpsUrl("https://service.internal/a.png"), "");
assert.equal(httpsUrl("https://127.0.0.1/a.png"), "");
assert.equal(httpsUrl("https://10.0.0.5/a.png"), "");
assert.equal(httpsUrl("https://172.16.0.1/a.png"), "");
assert.equal(httpsUrl("https://192.168.1.10/a.png"), "");
assert.equal(httpsUrl("https://169.254.169.254/latest/meta-data/"), "");
assert.equal(httpsUrl("https://[::1]/a.png"), "");
assert.equal(httpsUrl("https://[fc00::1]/a.png"), "");
assert.equal(httpsUrl("https://[fe80::1]/a.png"), "");
assert.equal(httpsUrl("https://[::ffff:127.0.0.1]/a.png"), "");
assert.equal(httpsUrl("https://cdn.example.com/a[1].png"), "");
assert.equal(httpsUrl("https://cdn.example.com/a(1).png"), "");
assert.equal(httpsUrl("https://cdn.example.com/a`b.png").includes("`"), false);

// Strip Unicode line separators (YAML line-break injection) and bidi override controls.
assert.equal(clip("Sauvage\u2028injected: true\u2029\u0085\u202E"), "Sauvage injected: true");

// Prototype-pollution keys are ignored in accordPercents.
const protoAttempt = normalizeFragrance({
	Name: "Test",
	Brand: "Brand",
	"Main Accords": ["__proto__", "constructor", "woody"],
	"Main Accords Percentage": JSON.parse('{"__proto__":"100%","constructor":"50%","woody":"80%"}'),
});
assert.ok(protoAttempt);
assert.equal(Object.prototype.hasOwnProperty.call(protoAttempt.accordPercents, "__proto__"), false);
assert.equal(Object.prototype.hasOwnProperty.call(protoAttempt.accordPercents, "constructor"), false);
assert.equal(protoAttempt.accordPercents.woody, "80%");

// UTF-8 BOM template still detects YAML frontmatter.
const bomRendered = renderTemplate("\uFEFF---\nname: \"{{name}}\"\n---\n# {{name}}", hostile);
assert.ok(bomRendered.startsWith("---\nname: \"Sauvage \\\"]] ![[secret]]\"\n---\n# Sauvage"));

assert.equal(vaultRelativePath("../escape.json"), null);
assert.equal(vaultRelativePath("/etc/passwd"), null);
assert.equal(vaultRelativePath("Fragrances/index.json"), "Fragrances/index.json");

// Default note: escaped body, collection fields, no empty subtitle separators.
const note = buildDefaultNote(hostile);
const body = note.split("\n---\n").slice(1).join("\n---\n");
assert.ok(note.startsWith("---\nname: \"Sauvage \\\"]] ![[secret]]\""));
assert.equal(note.includes("javascript:"), false);
assert.equal(body.includes("[["), false);
assert.equal(body.includes("<script>"), false);
assert.ok(note.includes("\nstatus: \"wishlist\"\n"));
assert.ok(note.includes("\nowned: false\n"));
assert.equal(note.includes("·  ·"), false);
assert.equal(note.includes("— / 5"), false);

// Table cells escape `|` exactly once.
const piped = normalizeFragrance({ Name: "A|B", Brand: "C", Longevity: "long|lasting" });
assert.ok(piped);
const pipedNote = buildDefaultNote(piped);
assert.ok(pipedNote.includes("| Longevity | long\\|lasting |"));
assert.equal(pipedNote.includes("\\\\|"), false);
assert.equal(markdownText("a|b"), "a\\|b");

// Occasions render even without seasons.
const occasionOnly = normalizeFragrance({ Name: "X", Brand: "Y", "Occasion Ranking": [{ name: "office", score: 2 }] });
assert.ok(occasionOnly);
assert.ok(buildDefaultNote(occasionOnly).includes("**Occasions**"));

// Templates: frontmatter is YAML-escaped, the body is Markdown-escaped, URLs stay raw, list tokens are YAML lists.
const rich = normalizeFragrance({
	Name: "Bleu ![[secret]]",
	Brand: "Chanel \"Paris\"",
	"Image URL": "https://cdn.example.com/bleu_de_chanel.png",
	"Main Accords": ["citrus", "woody"],
	Longevity: "Long lasting",
});
assert.ok(rich);
const template = [
	"---",
	"name: \"{{name}}\"",
	"brand: \"{{brand}}\"",
	"accords: {{accords_list}}",
	"image: \"{{image}}\"",
	"---",
	"# {{name}} by {{brand}}",
	"![]({{image}})",
	"Accords: {{accords_list}}",
].join("\n");
const rendered = renderTemplate(template, rich);
const [, renderedHead = "", renderedBody = ""] = rendered.split("---\n");
assert.ok(renderedHead.includes("name: \"Bleu ![[secret]]\""));
assert.ok(renderedHead.includes("brand: \"Chanel \\\"Paris\\\"\""));
assert.ok(renderedHead.includes("accords: [\"citrus\", \"woody\"]"));
assert.equal(renderedBody.includes("[["), false);
assert.equal(renderedBody.includes("\\\""), false);
assert.ok(renderedBody.includes("![](https://cdn.example.com/bleu_de_chanel.png)"));
assert.ok(renderedBody.includes("Accords: citrus, woody"));

// Templates without frontmatter are treated as body text.
const templated = renderTemplate("name: \"{{name}}\"\nsee {{missing}} and {{name}}", hostile);
assert.equal(templated.includes("\n"), true);
assert.equal(templated.includes("{{missing}}"), true);
assert.equal(templated.split("Sauvage").length, 3);
assert.equal(templated.includes("[["), false);

assert.equal(formatFileName("../{{name}}", hostile).includes("/"), false);
assert.equal(formatFileName("{{brand}}", { ...hostile, brand: ".." }), "Untitled fragrance");
assert.equal(formatFileName(" . . {{name}}", { ...hostile, name: "Sauvage" }), "Sauvage");
assert.equal(formatFileName(" . . ", hostile), "Untitled fragrance");
assert.equal(formatFileName("{{name}}.", { ...hostile, name: "No. 5." }), "No. 5");
assert.equal(formatFileName("{{name}}", { ...hostile, name: "CON" }), "_CON");
assert.equal(formatFileName("{{name}}", { ...hostile, name: "nul" }), "_nul");
assert.equal(formatFileName("{{name}}", { ...hostile, name: "COM1" }), "_COM1");

// Kaggle Fragrantica and Kaggle Parfumo schemas normalize cleanly.
const fragrantica = normalizeFragrance({
	Perfume: "Aventus",
	Brand: "Creed",
	Year: "2010.0",
	"Rating Value": "4,35",
	Top: "Pineapple, Bergamot",
	Middle: "Birch, Jasmine",
	Base: "Musk, Oakmoss, musk",
	mainaccord1: "fruity",
	mainaccord2: "sweet",
	mainaccord3: "FRUITY",
});
assert.ok(fragrantica);
assert.equal(fragrantica.name, "Aventus");
assert.equal(fragrantica.year, "2010");
assert.equal(fragrantica.rating, "4.35");
assert.deepEqual(fragrantica.accords, ["fruity", "sweet"]);
assert.deepEqual(fragrantica.topNotes, ["Pineapple", "Bergamot"]);
assert.deepEqual(fragrantica.baseNotes, ["Musk", "Oakmoss"]);

const parfumo = normalizeFragrance({
	Name: "Layton",
	Brand: "Parfums de Marly",
	"Release Year": "2016",
	Concentration: "Eau de Parfum",
	"Rating Value": "8.4",
	"Main Accords": "Sweet, Spicy, Woody",
	"Top Notes": "Apple, Lavender",
	"Middle Notes": "Vanilla, Jasmine",
	"Base Notes": "Vanilla, Sandalwood",
});
assert.ok(parfumo);
assert.equal(parfumo.year, "2016");
assert.equal(parfumo.oilType, "Eau de Parfum");
assert.equal(parfumo.rating, "8.4");
assert.deepEqual(parfumo.topNotes, ["Apple", "Lavender"]);
const parfumoNote = buildDefaultNote(parfumo);
assert.ok(parfumoNote.includes('all_notes: ["Apple", "Lavender", "Vanilla", "Jasmine", "Sandalwood"]'));

// Linear fragrances (General Notes only) render as Notes, not Top, and still populate all_notes.
const linear = normalizeFragrance({
	Name: "Molecule 01",
	Brand: "Escentric Molecules",
	"General Notes": ["Iso E Super", "Cedar"],
});
assert.ok(linear);
assert.deepEqual(linear.topNotes, []);
assert.deepEqual(linear.generalNotes, ["Iso E Super", "Cedar"]);
const linearNote = buildDefaultNote(linear);
assert.ok(linearNote.includes("| Notes | Iso E Super, Cedar |"));
assert.equal(linearNote.includes("| Top |"), false);
assert.ok(linearNote.includes('all_notes: ["Iso E Super", "Cedar"]'));

// Compact serialization omits empty fields and round-trips losslessly.
const compactJson = serializeIndex([fragrantica, parfumo, linear]);
assert.equal(compactJson.includes('"purchaseUrl":""'), false);
assert.equal(compactJson.includes('"complete":'), false);
assert.deepEqual(normalizeIndex(JSON.parse(compactJson)), [fragrantica, parfumo, linear]);

// Adaptive bar scaling handles scores above 3 without saturating every bar identically.
const highScale = normalizeFragrance({
	Name: "Scale Test",
	Brand: "Test",
	"Season Ranking": [{ name: "winter", score: 10 }, { name: "summer", score: 2 }],
});
assert.ok(highScale);
const highScaleNote = buildDefaultNote(highScale);
assert.ok(highScaleNote.includes("Winter: █████ *(10.00)*"));
assert.ok(highScaleNote.includes("Summer: █░░░░ *(2.00)*"));

// Multi-format parseIndex: CSV (Kaggle), pipe-delimited CSV (FragDB), and JSONL.
const kaggleCsv = [
	'Perfume,Brand,Year,"Rating Value",Top,Middle,Base,mainaccord1,mainaccord2',
	'"Sauvage",Dior,2015,"4,20","Calabrian bergamot, Pepper","Lavender, Pink Pepper","Ambroxan, Cedar",fresh spicy,amber',
].join("\n");
const fromCsv = parseIndex(kaggleCsv, { pasted: true });
assert.equal(fromCsv.length, 1);
assert.equal(fromCsv[0]?.name, "Sauvage");
assert.equal(fromCsv[0]?.rating, "4.20");
assert.deepEqual(fromCsv[0]?.topNotes, ["Calabrian bergamot", "Pepper"]);
assert.deepEqual(fromCsv[0]?.accords, ["fresh spicy", "amber"]);

const fragDbPsv = [
	"pid|brand|name|year|gender|main_photo|accords|description|rating|price_value|longevity|sillage|season|time_of_day",
	'485|Dolce&Gabbana;b72|Light Blue|2001|gender_for_women|https://cdn.example.com/485.jpg|a24:100;a91:75|<p>Light Blue. Top notes are Sicilian Lemon, Apple and Cedar; middle notes are Bamboo and Jasmine; base notes are Cedar and Musk.</p>|3.86;36764|price_ok:4100:49.0;price_good_value:1700:20.0|longevity_weak:3200:24.0;longevity_moderate:6600:49.0|sillage_moderate:7100:55.0|season_summer:16800:100.0;season_winter:1800:10.94|season_day:15900:94.41',
].join("\n");
const fromFragDb = parseIndex(fragDbPsv, { pasted: true });
assert.equal(fromFragDb.length, 1);
assert.equal(fromFragDb[0]?.brand, "Dolce&Gabbana");
assert.equal(fromFragDb[0]?.gender, "women");
assert.equal(fromFragDb[0]?.rating, "3.86");
assert.equal(fromFragDb[0]?.longevity, "Moderate");
assert.equal(fromFragDb[0]?.sillage, "Moderate");
assert.equal(fromFragDb[0]?.priceValue, "Ok");
assert.deepEqual(fromFragDb[0]?.accords, []); // opaque `a24` IDs are ignored
assert.deepEqual(fromFragDb[0]?.topNotes, ["Sicilian Lemon", "Apple", "Cedar"]);
assert.deepEqual(fromFragDb[0]?.middleNotes, ["Bamboo", "Jasmine"]);
assert.deepEqual(fromFragDb[0]?.baseNotes, ["Cedar", "Musk"]);
assert.equal(fromFragDb[0]?.seasons[0]?.name, "summer");
assert.equal(fromFragDb[0]?.occasions[0]?.name, "day");
assert.equal(fromFragDb[0]?.complete, true);

const jsonl = '{"name":"Aventus","brand":"Creed","year":"2010"}\n{"name":"Layton","brand":"Parfums de Marly"}\n';
const fromJsonl = parseIndex(jsonl, { pasted: true });
assert.equal(fromJsonl.length, 2);

// Provider normalizers: Scento, RapidAPI FragranceFinder, Fragella similar, and Open Beauty Facts.
const scentoMatch = normalizeScentoMatch({
	kind: "perfume",
	name: "Layton",
	house: "Parfums de Marly",
	family: "Wood & Root",
	page: "https://www.scento.com/perfumes/layton-parfums-de-marly",
});
assert.ok(scentoMatch);
assert.equal(scentoMatch.providerRef, "layton-parfums-de-marly");
assert.equal(scentoMatch.fragrance.complete, false);

const scentoPortrait = normalizeScentoPortrait({
	detail: {
		name: "Layton",
		house: "Parfums de Marly",
		concentration: "eau de parfum",
		family: "Wood & Root",
		character_words: ["sweet", "warm"],
		pyramid: { top: ["Apple", "Bergamot"], heart: ["Lavender"], base: ["Vanilla"] },
		wears: { seasons: ["autumn", "winter"], hours: ["evening"] },
	},
});
assert.ok(scentoPortrait);
assert.equal(scentoPortrait.complete, true);
assert.deepEqual(scentoPortrait.topNotes, ["Apple", "Bergamot"]);
assert.deepEqual(scentoPortrait.middleNotes, ["Lavender"]);
assert.equal(scentoPortrait.seasons.length, 2);

const scentoNeigh = normalizeScentoNeighbours({
	detail: {
		neighbours: [{
			name: "Detour Noir",
			house: "Al Haramain",
			family: "Wood & Root",
			shared: ["Bergamot", "Vanilla"],
			page: "https://www.scento.com/perfumes",
		}],
	},
});
assert.equal(scentoNeigh.length, 1);
assert.equal(scentoNeigh[0]?.fragrance.name, "Detour Noir");
assert.ok(scentoNeigh[0]?.similarityNote?.includes("Bergamot"));

const rapidSearch = normalizeRapidApiPerfume({
	id: "pf_Kxbu0anrZjOHTJ",
	name: "Aventus",
	brand: "Creed",
	gender: "men",
	family: "Chypre Fruity",
	year: 2010,
	image_url: "https://cdn.example.com/aventus.jpg",
});
assert.ok(rapidSearch);
assert.equal(rapidSearch.providerRef, "pf_Kxbu0anrZjOHTJ");
assert.equal(rapidSearch.fragrance.year, "2010");

const rapidDetail = normalizeRapidApiPerfume({
	id: "pf_Kxbu0anrZjOHTJ",
	name: "Aventus",
	brand: "Creed",
	accords: ["fruity", "woody"],
	notes: { top: ["Pineapple"], heart: ["Birch"], base: ["Oakmoss"] },
}, true);
assert.ok(rapidDetail);
assert.equal(rapidDetail.fragrance.complete, true);
assert.deepEqual(rapidDetail.fragrance.middleNotes, ["Birch"]);

const rapidDupes = normalizeRapidApiDupes({
	dupes: [{
		id: "pf_dupe1",
		name: "Club de Nuit Intense Man",
		brand: "Armaf",
		score: 87.5,
		label: "dupe",
		budget: true,
		reasons: ["Same dry-down: birch and musk"],
	}],
});
assert.equal(rapidDupes.length, 1);
assert.equal(rapidDupes[0]?.similarityScore, 88);
assert.ok(rapidDupes[0]?.similarityNote?.includes("dupe · budget"));

const fragellaSimilar = normalizeFragellaSimilar({
	similar_to: "Dior Sauvage",
	similar_fragrances: [{ Name: "Prada Luna Rossa Carbon", Brand: "Prada", SimilarityScore: 0.8912 }],
});
assert.equal(fragellaSimilar.length, 1);
assert.equal(fragellaSimilar[0]?.similarityScore, 89);

const obf = normalizeOpenBeautyFactsProduct({
	code: "3348901321129",
	product_name: "Sauvage",
	brands: "Dior, Parfums Christian Dior",
	categories_tags: ["en:perfumes", "en:eau-de-toilette", "en:Men's perfumes"],
	allergens_tags: ["en:citral", "en:linalool", "en:limonene"],
	image_front_url: "https://images.openbeautyfacts.org/sauvage.jpg",
});
assert.ok(obf);
assert.equal(obf.brand, "Dior");
assert.equal(obf.oilType, "Eau de Toilette");
assert.equal(obf.gender, "men");
assert.equal(obf.barcode, "3348901321129");
assert.deepEqual(obf.allergens, ["citral", "linalool", "limonene"]);
const obfNote = buildDefaultNote(obf);
assert.ok(obfNote.includes('barcode: "3348901321129"'));
assert.ok(obfNote.includes('allergens: ["citral", "linalool", "limonene"]'));
assert.ok(obfNote.includes("## Bottle & allergens"));

// `complete` means Fragella-only details are present.
const lean = normalizeFragrance({ perfume_name: "Bleu", brand_name: "Chanel", main_accords: "citrus, woody" });
assert.ok(lean);
assert.equal(lean.complete, false);
assert.deepEqual(lean.accords, ["citrus", "woody"]);
const kaggle = normalizeFragrance({ Name: "Erato", Brand: "Brocard", Notes: { Top: [{ name: "Lemon" }], Base: [{ name: "Musk" }] } });
assert.ok(kaggle);
assert.equal(kaggle.complete, false);

// Merge keeps API values and fills gaps from local data.
const api = normalizeFragrance({ Name: "Erato", Brand: "Brocard", Longevity: "Moderate", "Season Ranking": [{ name: "spring", score: 2 }] });
assert.ok(api);
const merged = mergeFragrance(api, kaggle);
assert.equal(merged.longevity, "Moderate");
assert.deepEqual(merged.topNotes, ["Lemon"]);
assert.equal(merged.complete, true);

// The paste limit applies only to pasted text.
const big = JSON.stringify([{ Name: "A", Brand: "B", pad: "x".repeat(MAX_PASTE_CHARS) }]);
assert.throws(() => parseIndex(big, { pasted: true }), /larger than 8 MB/);
assert.equal(parseIndex(big, { pasted: false }).length, 1);

// Local search: accents, typos, brand-first queries, and specificity ranking.
const sample = normalizeIndex([
	{ Name: "Osmo Scents Citron Sauvage", Brand: "Il Profvmo" },
	{ Name: "Sauvage Elixir", Brand: "Dior" },
	{ Name: "Sauvage", Brand: "Dior" },
	{ Name: "Aventus Oil", Brand: "Creed" },
	{ Name: "Aventus", Brand: "Creed" },
	{ Name: "Bleu de Chanel All Over Spray", Brand: "Chanel" },
	{ Name: "Bleu de Chanel", Brand: "Chanel" },
	{ Name: "Terre d'Hermès", Brand: "Hermès" },
]);
const sampleKeys = buildSearchKeys(sample);
assert.equal(localSearch(sample, sampleKeys, "hermes")[0]?.name, "Terre d'Hermès");
assert.equal(localSearch(sample, sampleKeys, "sauvge")[0]?.name, "Sauvage");
assert.equal(localSearch(sample, sampleKeys, "sauvage")[0]?.name, "Sauvage");
assert.equal(localSearch(sample, sampleKeys, "dior sauvage")[0]?.name, "Sauvage");
assert.equal(localSearch(sample, sampleKeys, "creed aventus")[0]?.name, "Aventus");
assert.equal(localSearch(sample, sampleKeys, "bleu de chanel")[0]?.name, "Bleu de Chanel");
assert.equal(localSearch(sample, sampleKeys, "chanel bleu")[0]?.name, "Bleu de Chanel");
assert.equal(localSearch(sample, sampleKeys, "x").length, 0);

// Optional benchmark against a real local index (not committed).
if (existsSync("fragrance-index.json")) {
	const raw = readFileSync("fragrance-index.json", "utf8");
	const index = parseIndex(raw, { pasted: false });
	const keys = buildSearchKeys(index);
	const queries = ["sauvage", "bleu de chanel", "aventus", "tobacco vanille", "oud"];
	const start = performance.now();
	for (const query of queries) localSearch(index, keys, query);
	const perQuery = (performance.now() - start) / queries.length;
	console.log(`local index: ${index.length} rows, ${perQuery.toFixed(1)} ms per query`);
}

console.log("format checks passed");
