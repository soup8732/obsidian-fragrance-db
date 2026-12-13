import { requestUrl } from "obsidian";
import { type Fragrance, clip, isRecord, normalizeFragrance } from "./format";

export const API_ORIGIN = "https://api.fragella.com";

export interface Usage {
	plan: string;
	requestsMade: number;
	requestsRemaining: number;
	reset: string;
}

export class FragellaAPI {
	constructor(private getApiKey: () => string) {}

	private async get(path: string): Promise<unknown> {
		const apiKey = this.getApiKey();
		if (!apiKey) {
			throw new Error("Add a Fragella API key in settings first.");
		}
		const response = await requestUrl({
			url: `${API_ORIGIN}${path}`,
			method: "GET",
			headers: { "x-api-key": apiKey },
			throw: false,
		});
		if (response.status === 401 || response.status === 403) {
			throw new Error("Fragella API key was rejected. Check your key in settings.");
		}
		if (response.status === 429) {
			throw new Error("Fragella API rate limit or quota reached. Try again later.");
		}
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`Fragella request failed (${response.status}).`);
		}
		try {
			return response.json as unknown;
		} catch {
			throw new Error("Fragella returned an invalid JSON response.");
		}
	}

	async search(query: string, limit = 12): Promise<Fragrance[]> {
		const q = clip(query, 120);
		if (q.length < 2) return [];
		const bounded = Math.max(1, Math.min(20, limit));
		const body = await this.get(`/api/v1/fragrances?search=${encodeURIComponent(q)}&limit=${bounded}`);
		if (!Array.isArray(body)) throw new Error("Fragella returned an unexpected response.");
		return body
			.slice(0, bounded)
			.map((item) => normalizeFragrance(item))
			.filter((item): item is Fragrance => item !== null);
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
