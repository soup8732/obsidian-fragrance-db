import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
	buildDefaultNote,
	buildSearchKeys,
	formatFileName,
	httpsUrl,
	localSearch,
	markdownText,
	MAX_PASTE_CHARS,
	mergeFragrance,
	normalizeFragrance,
	normalizeIndex,
	parseIndex,
	renderTemplate,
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

// Local search: accents, typos, ranking.
const sample = normalizeIndex([
	{ Name: "Terre d'Hermès", Brand: "Hermès" },
	{ Name: "Sauvage", Brand: "Dior" },
	{ Name: "Bleu de Chanel", Brand: "Chanel" },
]);
const sampleKeys = buildSearchKeys(sample);
assert.equal(localSearch(sample, sampleKeys, "hermes")[0]?.name, "Terre d'Hermès");
assert.equal(localSearch(sample, sampleKeys, "sauvge")[0]?.name, "Sauvage");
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
