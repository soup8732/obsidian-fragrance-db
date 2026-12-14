import { requestUrl } from "obsidian";
import {
	type Fragrance,
	type ProviderResult,
	clip,
	isRecord,
	normalizeFragellaSimilar,
	normalizeFragrance,
	normalizeOpenBeautyFactsProduct,
	normalizeRapidApiDupes,
	normalizeRapidApiPerfume,
	normalizeScentoMatch,
	normalizeScentoNeighbours,
	normalizeScentoPortrait,
	searchKey,
} from "./format";

export type ProviderId = "fragella" | "scento" | "rapidapi" | "open-beauty-facts";

export const PROVIDER_IDS: readonly ProviderId[] = ["fragella", "scento", "rapidapi", "open-beauty-facts"];

export function isProviderId(value: unknown): value is ProviderId {
	return value === "fragella" || value === "scento" || value === "rapidapi" || value === "open-beauty-facts";
}

export const API_ORIGIN = "https://api.fragella.com";
export const SCENTO_ORIGIN = "https://www.scento.com/api/perfume/v1";
export const RAPIDAPI_HOST = "fragrancefinder-api.p.rapidapi.com";
export const RAPIDAPI_ORIGIN = `https://${RAPIDAPI_HOST}`;
export const OBF_ORIGIN = "https://world.openbeautyfacts.org";

const OBF_FIELDS = "code,product_name,product_name_en,generic_name,brands,categories_tags,image_front_url,image_url,allergens_tags,quantity";
const OBF_USER_AGENT = "FragranceDB-Obsidian/1.0 (https://github.com/soup8732/obsidian-fragrance-db)";

export interface Usage {
	plan: string;
	requestsMade: number;
	requestsRemaining: number;
	reset: string;
}

export interface FragranceProvider {
	readonly id: ProviderId;
	readonly name: string;
	readonly requiresKey: boolean;
	readonly minQueryLength: number;
	readonly supportsSimilar: boolean;
	readonly supportsUsage: boolean;
	isConfigured(): boolean;
	search(query: string, limit?: number): Promise<ProviderResult[]>;
	fetchDetails?(result: ProviderResult): Promise<Fragrance | null>;
	similar?(query: string, limit?: number): Promise<ProviderResult[]>;
	checkUsage?(): Promise<Usage>;
}

async function fetchJson(
	url: string,
	headers: Record<string, string>,
	providerName: string,
	options?: { allow404?: boolean },
): Promise<{ status: number; body: unknown }> {
	const response = await requestUrl({
		url,
		method: "GET",
		headers,
		throw: false,
	});
	if (options?.allow404 && response.status === 404) {
		return { status: 404, body: null };
	}
	if (response.status === 401 || response.status === 403) {
		throw new Error(`${providerName} API key was rejected. Check your key in settings.`);
	}
	if (response.status === 429) {
		throw new Error(`${providerName} rate limit or quota reached. Try again later.`);
	}
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`${providerName} request failed (${response.status}).`);
	}
	try {
		return { status: response.status, body: response.json as unknown };
	} catch {
		throw new Error(`${providerName} returned an invalid JSON response.`);
	}
}

export class FragellaProvider implements FragranceProvider {
	readonly id = "fragella" as const;
	readonly name = "Fragella";
	readonly requiresKey = true;
	readonly minQueryLength = 2;
	readonly supportsSimilar = true;
	readonly supportsUsage = true;

	constructor(private getApiKey: () => string) {}

	isConfigured(): boolean {
		return this.getApiKey().length > 0;
	}

	private async get(path: string): Promise<unknown> {
		const apiKey = this.getApiKey();
		if (!apiKey) throw new Error("Add a Fragella API key in settings first.");
		const { body } = await fetchJson(`${API_ORIGIN}${path}`, { "x-api-key": apiKey }, this.name);
		return body;
	}

	async search(query: string, limit = 12): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const body = await this.get(`/api/v1/fragrances?search=${encodeURIComponent(q)}&limit=${bounded}`);
		if (!Array.isArray(body)) throw new Error("Fragella returned an unexpected response.");
		return body
			.slice(0, bounded)
			.map((item) => normalizeFragrance(item))
			.filter((item): item is Fragrance => item !== null)
			.map((fragrance) => ({ fragrance }));
	}

	async fetchDetails(result: ProviderResult): Promise<Fragrance | null> {
		const matches = await this.search(`${result.fragrance.brand} ${result.fragrance.name}`, 5);
		const targetName = searchKey(result.fragrance.name);
		const targetBrand = searchKey(result.fragrance.brand);
		const exact = matches.find(
			(item) => searchKey(item.fragrance.name) === targetName && searchKey(item.fragrance.brand) === targetBrand,
		);
		return exact ? exact.fragrance : null;
	}

	async similar(query: string, limit = 12): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const body = await this.get(`/api/v1/fragrances/similar?name=${encodeURIComponent(q)}&limit=${bounded}`);
		return normalizeFragellaSimilar(body, bounded);
	}

	async checkUsage(): Promise<Usage> {
		const body = await this.get("/api/v1/usage");
		if (!isRecord(body)) throw new Error("Fragella returned an unexpected response.");
		const usage = isRecord(body.usage) ? body.usage : {};
		const billing = isRecord(body.billing_period) ? body.billing_period : {};
		let reset = "unknown";
		if (typeof billing.end === "string" && billing.end.trim()) {
			const parsed = new Date(billing.end);
			if (!Number.isNaN(parsed.getTime())) reset = parsed.toLocaleDateString();
		}
		return {
			plan: clip(typeof body.plan === "string" ? body.plan : "unknown", 40) || "unknown",
			requestsMade: typeof usage.requests_made === "number" ? usage.requests_made : 0,
			requestsRemaining: typeof usage.requests_remaining === "number" ? usage.requests_remaining : 0,
			reset: clip(reset, 40) || "unknown",
		};
	}
}

export class ScentoProvider implements FragranceProvider {
	readonly id = "scento" as const;
	readonly name = "Scento";
	readonly requiresKey = false;
	readonly minQueryLength = 2;
	readonly supportsSimilar = true;
	readonly supportsUsage = false;

	isConfigured(): boolean {
		return true;
	}

	async search(query: string, limit = 12): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const { body } = await fetchJson(
			`${SCENTO_ORIGIN}/perfumes?q=${encodeURIComponent(q)}&lang=en`,
			{ Accept: "application/json" },
			this.name,
		);
		const detail = isRecord(body) && isRecord(body.detail) ? body.detail : null;
		const matches = detail && Array.isArray(detail.matches) ? detail.matches : [];
		return matches
			.slice(0, bounded)
			.map((item) => normalizeScentoMatch(item))
			.filter((item): item is ProviderResult => item !== null);
	}

	async fetchDetails(result: ProviderResult): Promise<Fragrance | null> {
		let slug = result.providerRef;
		if (!slug) {
			const matches = await this.search(`${result.fragrance.brand} ${result.fragrance.name}`, 5);
			const targetName = searchKey(result.fragrance.name);
			const targetBrand = searchKey(result.fragrance.brand);
			const exact = matches.find(
				(item) => searchKey(item.fragrance.name) === targetName && searchKey(item.fragrance.brand) === targetBrand,
			);
			slug = exact?.providerRef;
		}
		if (!slug) return null;
		const { status, body } = await fetchJson(
			`${SCENTO_ORIGIN}/perfumes/${encodeURIComponent(slug)}?lang=en`,
			{ Accept: "application/json" },
			this.name,
			{ allow404: true },
		);
		if (status === 404) return null;
		return normalizeScentoPortrait(body);
	}

	async similar(query: string, limit = 12): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const first = await fetchJson(
			`${SCENTO_ORIGIN}/perfumes/${encodeURIComponent(q)}/neighbours?lang=en`,
			{ Accept: "application/json" },
			this.name,
			{ allow404: true },
		);
		if (first.status !== 404) return normalizeScentoNeighbours(first.body, bounded);

		// Resolve human queries like "Dior Sauvage" to a Scento slug before asking for neighbours.
		const matches = await this.search(q, 1);
		const slug = matches[0]?.providerRef;
		if (!slug) return [];
		const resolved = await fetchJson(
			`${SCENTO_ORIGIN}/perfumes/${encodeURIComponent(slug)}/neighbours?lang=en`,
			{ Accept: "application/json" },
			this.name,
			{ allow404: true },
		);
		if (resolved.status === 404) return [];
		return normalizeScentoNeighbours(resolved.body, bounded);
	}
}

export class RapidApiProvider implements FragranceProvider {
	readonly id = "rapidapi" as const;
	readonly name = "RapidAPI";
	readonly requiresKey = true;
	readonly minQueryLength = 3;
	readonly supportsSimilar = true;
	readonly supportsUsage = false;

	constructor(private getApiKey: () => string) {}

	isConfigured(): boolean {
		return this.getApiKey().length > 0;
	}

	private headers(): Record<string, string> {
		const apiKey = this.getApiKey();
		if (!apiKey) throw new Error("Add a RapidAPI key in settings first.");
		return {
			"X-RapidAPI-Key": apiKey,
			"X-RapidAPI-Host": RAPIDAPI_HOST,
		};
	}

	async search(query: string, limit = 10): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(10, limit));
		const { body } = await fetchJson(
			`${RAPIDAPI_ORIGIN}/v1/search?q=${encodeURIComponent(q)}&limit=${bounded}`,
			this.headers(),
			this.name,
		);
		const results = isRecord(body) && Array.isArray(body.results) ? body.results : [];
		return results
			.slice(0, bounded)
			.map((item) => normalizeRapidApiPerfume(item, false))
			.filter((item): item is ProviderResult => item !== null);
	}

	async fetchDetails(result: ProviderResult): Promise<Fragrance | null> {
		let id = result.providerRef;
		if (!id) {
			const matches = await this.search(`${result.fragrance.brand} ${result.fragrance.name}`, 5);
			const targetName = searchKey(result.fragrance.name);
			const targetBrand = searchKey(result.fragrance.brand);
			const exact = matches.find(
				(item) => searchKey(item.fragrance.name) === targetName && searchKey(item.fragrance.brand) === targetBrand,
			);
			id = exact?.providerRef;
		}
		if (!id) return null;
		const { status, body } = await fetchJson(
			`${RAPIDAPI_ORIGIN}/v1/perfumes/${encodeURIComponent(id)}`,
			this.headers(),
			this.name,
			{ allow404: true },
		);
		if (status === 404) return null;
		return normalizeRapidApiPerfume(body, true)?.fragrance ?? null;
	}

	async similar(query: string, limit = 12): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(24, limit));
		const { body } = await fetchJson(
			`${RAPIDAPI_ORIGIN}/v1/dupes?q=${encodeURIComponent(q)}&limit=${bounded}`,
			this.headers(),
			this.name,
			{ allow404: true },
		);
		if (!body) return [];
		return normalizeRapidApiDupes(body, bounded);
	}
}

export class OpenBeautyFactsProvider implements FragranceProvider {
	readonly id = "open-beauty-facts" as const;
	readonly name = "Open Beauty Facts";
	readonly requiresKey = false;
	readonly minQueryLength = 2;
	readonly supportsSimilar = false;
	readonly supportsUsage = false;

	isConfigured(): boolean {
		return true;
	}

	async search(query: string, limit = 12): Promise<ProviderResult[]> {
		const q = clip(query, 120);
		if (q.length < this.minQueryLength) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const { body } = await fetchJson(
			`${OBF_ORIGIN}/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=${bounded}&fields=${encodeURIComponent(OBF_FIELDS)}`,
			{ "User-Agent": OBF_USER_AGENT, Accept: "application/json" },
			this.name,
		);
		const products = isRecord(body) && Array.isArray(body.products) ? body.products : [];
		return products
			.slice(0, bounded)
			.map((item) => normalizeOpenBeautyFactsProduct(item))
			.filter((item): item is Fragrance => item !== null)
			.map((fragrance) => ({ fragrance }));
	}

	async lookupBarcode(rawBarcode: string): Promise<Fragrance | null> {
		const barcode = rawBarcode.replace(/\s+/g, "");
		if (!/^\d{8,14}$/.test(barcode)) {
			throw new Error("Enter an 8 to 14 digit EAN or UPC barcode.");
		}
		const { status, body } = await fetchJson(
			`${OBF_ORIGIN}/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${encodeURIComponent(OBF_FIELDS)}`,
			{ "User-Agent": OBF_USER_AGENT, Accept: "application/json" },
			this.name,
			{ allow404: true },
		);
		if (status === 404 || !isRecord(body) || body.status !== 1 || !isRecord(body.product)) {
			return null;
		}
		return normalizeOpenBeautyFactsProduct(body.product);
	}
}
