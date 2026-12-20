/**
 * omp-zh-title — Zero-patch plugin that instructs oh-my-pi's background summarizers
 * (session titles, idle recaps, and memory extraction/consolidation) to output Simplified Chinese (简体中文).
 *
 * Injection strategy:
 * - Official `before_provider_request` hook: covers `<title-request>` (default `fork` title mode),
 *   `<recap>` (idle recap via `runEphemeralTurn`), and any routed `title-system.md` request.
 *   Preserves card icons (`nf`/`emoji`), ASCII card codes, and main conversation prompt caching.
 * - Surgical `globalThis.fetch` signature wrapper: covers background `completeSimple()` calls that
 *   bypass `before_provider_request` in oh-my-pi (`memories/index.ts`, `mnemopi/backend.ts`,
 *   `sharpshooter/extract.ts`, `sharpshooter/consolidate.ts`, and `title-system.md` tiny mode).
 *   Zero JSON parsing / zero overhead unless `init.body` is a string matching an exact multi-word
 *   prompt signature.
 * - Runtime control: `/zh-title [on|off|status]`.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CONFIG_PATH = path.join(os.homedir(), ".omp", "zh-title.json");
const FETCH_PATCH_MARKER = Symbol.for("omp-zh-title.fetchPatched");

export type PatchCategory = "title" | "recap" | "memory";

interface PromptRule {
	readonly id: string;
	readonly category: PatchCategory;
	readonly rule: string;
	readonly match: (text: string) => boolean;
	readonly inject: (text: string, rule: string) => string;
}

const TITLE_FORK_OPEN_TAG = "<title-request>";
const TITLE_FORK_CLOSE_TAG = "</title-request>";
const TITLE_SYSTEM_SIGNATURE = "You are a title function for a coding agent.";
const TITLE_SYSTEM_ANCHOR = "Title rules:";

const RECAP_OPEN_TAG = "<recap>";
const RECAP_CLOSE_TAG = "</recap>";
const RECAP_SIGNATURE = "User stepped away; returning. Recap:";

const LOCAL_MEM_STAGE1_SIG = "Memory-stage-one extractor.";
const LOCAL_MEM_STAGE2_SYS_SIG = "You are the memory-stage-two consolidator.";
const LOCAL_MEM_STAGE2_USER_SIG = "Memory consolidation agent.";
const LOCAL_MEM_STAGE2_USER_SIG2 = "Memory root: memory://root";

const MNEMOPI_EXTRACT_SIG = "You are a precise long-term memory extractor.";
const MNEMOPI_CONSOLIDATE_SIG = "Summarize memories in 1-3 concise sentences.";

const SHARPSHOOTER_EXTRACT_SIG =
	"You extract durable PROJECT DECISIONS from a single user prompt in a coding-agent session.";
const SHARPSHOOTER_CONSOLIDATE_SIG = "You are the sharpshooter memory consolidator.";

const ZH_TITLE_RULE =
	"- Title language: ALWAYS write the session title text in Simplified Chinese (简体中文). Keep any `code` attribute as 1-6 ASCII letters/digits and keep `nf`/`emoji` icons unchanged.";
const ZH_SYSTEM_TITLE_RULE =
	"- Language: ALWAYS write the `<title>` text in Simplified Chinese (简体中文).";
const ZH_RECAP_RULE =
	"- Language: ALWAYS write the recap in Simplified Chinese (简体中文), keeping it concise (1-2 plain sentences, no markdown).";
const ZH_LOCAL_MEM_STAGE1_RULE =
	"- Language: ALWAYS write `rollout_summary` and `raw_memory` prose in Simplified Chinese (简体中文). Keep `rollout_slug` as short lowercase ASCII letters/numbers/_ (or null), and preserve names, paths, commands, versions, and code identifiers verbatim.";
const ZH_LOCAL_MEM_STAGE2_RULE =
	"- Language: ALWAYS write `memory_md`, `memory_summary`, and `skill.content` prose in Simplified Chinese (简体中文). Keep skill names, file paths, commands, and code identifiers verbatim.";
const ZH_MNEMOPI_EXTRACT_RULE =
	"- Language override: ALWAYS write extracted facts in Simplified Chinese (简体中文). Preserve names, numbers, paths, ports, versions, and dates verbatim. If nothing qualifies, still output exactly NO_FACTS.";
const ZH_MNEMOPI_CONSOLIDATE_RULE =
	"- Language: ALWAYS write summary sentences in Simplified Chinese (简体中文). Preserve names, numbers, versions, dates, and code identifiers verbatim.";
const ZH_SHARPSHOOTER_EXTRACT_RULE =
	"- Language: ALWAYS write decision statements, `rationale`, and `rejectedAlternative` in Simplified Chinese (简体中文). CRITICAL: `evidence` MUST remain an exact, contiguous, byte-for-byte substring of the current user prompt (do NOT translate `evidence`).";
const ZH_SHARPSHOOTER_CONSOLIDATE_RULE =
	"- Language: ALWAYS write bullet prose and section headings in Simplified Chinese (简体中文). Keep file names (`architecture.md`, `product.md`, `style.md`) and technical identifiers verbatim.";

const appendRule = (text: string, rule: string): string => `${text.trimEnd()}\n\n${rule}`;

const PROMPT_RULES: readonly PromptRule[] = [
	// 1. Session title (`prompts/system/title-fork.md`)
	{
		id: "title-fork",
		category: "title",
		rule: ZH_TITLE_RULE,
		match: text => text.includes(TITLE_FORK_OPEN_TAG) && text.includes(TITLE_FORK_CLOSE_TAG),
		inject: (text, rule) => {
			const idx = text.lastIndexOf(TITLE_FORK_CLOSE_TAG);
			return `${text.slice(0, idx)}${rule}\n${text.slice(idx)}`;
		},
	},
	// 2. Session title (`prompts/system/title-system.md`, online/tiny mode)
	{
		id: "title-system",
		category: "title",
		rule: ZH_SYSTEM_TITLE_RULE,
		match: text => text.includes(TITLE_SYSTEM_SIGNATURE),
		inject: (text, rule) => {
			const idx = text.indexOf(TITLE_SYSTEM_ANCHOR);
			if (idx !== -1) {
				const insertAt = idx + TITLE_SYSTEM_ANCHOR.length;
				return `${text.slice(0, insertAt)}\n${rule}${text.slice(insertAt)}`;
			}
			return appendRule(text, rule);
		},
	},
	// 3. Idle recap (`prompts/system/recap-user.md`)
	{
		id: "recap-user",
		category: "recap",
		rule: ZH_RECAP_RULE,
		match: text =>
			text.includes(RECAP_OPEN_TAG) &&
			text.includes(RECAP_CLOSE_TAG) &&
			text.includes(RECAP_SIGNATURE),
		inject: (text, rule) => {
			const idx = text.lastIndexOf(RECAP_CLOSE_TAG);
			return `${text.slice(0, idx)}${rule}\n${text.slice(idx)}`;
		},
	},
	// 4. Built-in local memory Stage 1 (`prompts/memories/stage_one_system.md`)
	{
		id: "local-memory-stage1",
		category: "memory",
		rule: ZH_LOCAL_MEM_STAGE1_RULE,
		match: text => text.includes(LOCAL_MEM_STAGE1_SIG),
		inject: appendRule,
	},
	// 5. Built-in local memory Stage 2 system (`prompts/memories/consolidation_system.md`)
	{
		id: "local-memory-stage2-system",
		category: "memory",
		rule: ZH_LOCAL_MEM_STAGE2_RULE,
		match: text => text.includes(LOCAL_MEM_STAGE2_SYS_SIG),
		inject: appendRule,
	},
	// 6. Built-in local memory Stage 2 user (`prompts/memories/consolidation.md`)
	{
		id: "local-memory-stage2-user",
		category: "memory",
		rule: ZH_LOCAL_MEM_STAGE2_RULE,
		match: text => text.includes(LOCAL_MEM_STAGE2_USER_SIG) && text.includes(LOCAL_MEM_STAGE2_USER_SIG2),
		inject: appendRule,
	},
	// 7. Mnemopi extraction (`prompts/system/memory-extraction-system.md`)
	{
		id: "mnemopi-extract",
		category: "memory",
		rule: ZH_MNEMOPI_EXTRACT_RULE,
		match: text => text.includes(MNEMOPI_EXTRACT_SIG),
		inject: appendRule,
	},
	// 8. Mnemopi consolidation (`prompts/system/memory-consolidation-system.md`)
	{
		id: "mnemopi-consolidate",
		category: "memory",
		rule: ZH_MNEMOPI_CONSOLIDATE_RULE,
		match: text => text.includes(MNEMOPI_CONSOLIDATE_SIG),
		inject: appendRule,
	},
	// 9. Sharpshooter extraction (`prompts/memories/sharpshooter-extract-system.md`)
	{
		id: "sharpshooter-extract",
		category: "memory",
		rule: ZH_SHARPSHOOTER_EXTRACT_RULE,
		match: text => text.includes(SHARPSHOOTER_EXTRACT_SIG),
		inject: appendRule,
	},
	// 10. Sharpshooter consolidation (`prompts/memories/sharpshooter-consolidate-system.md`)
	{
		id: "sharpshooter-consolidate",
		category: "memory",
		rule: ZH_SHARPSHOOTER_CONSOLIDATE_RULE,
		match: text => text.includes(SHARPSHOOTER_CONSOLIDATE_SIG),
		inject: appendRule,
	},
];

/** Exact multi-word signatures for zero-parse fast-path inside `globalThis.fetch`. */
const FETCH_FAST_SIGNATURES: readonly string[] = [
	TITLE_SYSTEM_SIGNATURE,
	RECAP_SIGNATURE,
	LOCAL_MEM_STAGE1_SIG,
	LOCAL_MEM_STAGE2_SYS_SIG,
	LOCAL_MEM_STAGE2_USER_SIG2,
	MNEMOPI_EXTRACT_SIG,
	MNEMOPI_CONSOLIDATE_SIG,
	SHARPSHOOTER_EXTRACT_SIG,
	SHARPSHOOTER_CONSOLIDATE_SIG,
];

interface Config {
	enabled?: boolean;
}

function readConfig(): Config {
	try {
		if (!fs.existsSync(CONFIG_PATH)) return { enabled: true };
		const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8").replace(/^\uFEFF/, "")) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { enabled: true };
		return { enabled: (parsed as Record<string, unknown>).enabled !== false };
	} catch {
		return { enabled: true };
	}
}

function writeConfig(cfg: Config): void {
	try {
		fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
		fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
	} catch {
		// Ignore read-only home dirs
	}
}

let enabled = true;
const stats: Record<PatchCategory, number> = {
	title: 0,
	recap: 0,
	memory: 0,
};
let fetchHookInstalled = false;

/** Inject the Chinese instruction into a prompt string if it matches any known summarizer/memory prompt. */
export function patchPromptText(text: string): { text: string; changed: boolean; categories: PatchCategory[] } {
	if (!text) return { text, changed: false, categories: [] };
	let cur = text;
	const categories: PatchCategory[] = [];
	for (const def of PROMPT_RULES) {
		if (!def.match(cur)) continue;
		if (cur.includes(def.rule)) continue;
		cur = def.inject(cur, def.rule);
		if (!categories.includes(def.category)) categories.push(def.category);
	}
	return { text: cur, changed: cur !== text, categories };
}

/** Backwards-compatible alias for `patchPromptText`. */
export function patchTitlePromptText(text: string): { text: string; changed: boolean } {
	const res = patchPromptText(text);
	return { text: res.text, changed: res.changed };
}

/**
 * Non-destructively clone and patch any provider request payload shape:
 * - OpenAI Chat Completions / Anthropic Messages (`messages[].content`)
 * - OpenAI Responses API / Codex (`input[].content`)
 * - Google Gemini / Vertex (`systemInstruction.parts[]`, `contents[].parts[]`)
 * - Top-level `system` (string or block array) and `instructions` (string)
 */
export function patchProviderPayload(
	payload: unknown,
): { payload: unknown; changed: boolean; categories: PatchCategory[] } {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return { payload, changed: false, categories: [] };
	}
	const rec = payload as Record<string, unknown>;
	let clone: Record<string, unknown> | null = null;
	let anyChanged = false;
	const categories = new Set<PatchCategory>();

	const recordCategories = (cats: readonly PatchCategory[]) => {
		for (const c of cats) categories.add(c);
	};

	const setProp = (k: string, v: unknown) => {
		if (!clone) clone = { ...rec };
		clone[k] = v;
		anyChanged = true;
	};

	const patchContent = (val: unknown): { value: unknown; changed: boolean } => {
		if (typeof val === "string") {
			const res = patchPromptText(val);
			if (res.changed) recordCategories(res.categories);
			return { value: res.text, changed: res.changed };
		}
		if (Array.isArray(val)) {
			let arrChanged = false;
			const nextArr = val.map(item => {
				if (typeof item === "string") {
					const res = patchPromptText(item);
					if (res.changed) {
						arrChanged = true;
						recordCategories(res.categories);
					}
					return res.text;
				}
				if (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") {
					const block = item as Record<string, unknown>;
					const res = patchPromptText(block.text as string);
					if (res.changed) {
						arrChanged = true;
						recordCategories(res.categories);
						return { ...block, text: res.text };
					}
				}
				return item;
			});
			return { value: arrChanged ? nextArr : val, changed: arrChanged };
		}
		return { value: val, changed: false };
	};

	const patchMessageList = (list: unknown): { value: unknown; changed: boolean } => {
		if (!Array.isArray(list)) return { value: list, changed: false };
		let listChanged = false;
		const nextList = list.map(entry => {
			if (typeof entry === "string") {
				const res = patchPromptText(entry);
				if (res.changed) {
					listChanged = true;
					recordCategories(res.categories);
				}
				return res.text;
			}
			if (!entry || typeof entry !== "object") return entry;
			const msg = entry as Record<string, unknown>;
			if ("content" in msg) {
				const res = patchContent(msg.content);
				if (res.changed) {
					listChanged = true;
					return { ...msg, content: res.value };
				}
			}
			if (Array.isArray(msg.parts)) {
				const res = patchContent(msg.parts);
				if (res.changed) {
					listChanged = true;
					return { ...msg, parts: res.value };
				}
			}
			return entry;
		});
		return { value: listChanged ? nextList : list, changed: listChanged };
	};

	// 1. Top-level `system` / `instructions`
	if (rec.system !== undefined) {
		const res = patchContent(rec.system);
		if (res.changed) setProp("system", res.value);
	}
	if (typeof rec.instructions === "string") {
		const res = patchPromptText(rec.instructions);
		if (res.changed) {
			recordCategories(res.categories);
			setProp("instructions", res.text);
		}
	}
	// 2. OpenAI Chat Completions / Anthropic Messages (`messages`)
	if (Array.isArray(rec.messages)) {
		const res = patchMessageList(rec.messages);
		if (res.changed) setProp("messages", res.value);
	}
	// 3. OpenAI Responses API / Codex (`input`)
	if (rec.input !== undefined) {
		const res = Array.isArray(rec.input) ? patchMessageList(rec.input) : patchContent(rec.input);
		if (res.changed) setProp("input", res.value);
	}
	// 4. Google Gemini / Vertex (`systemInstruction`, `contents`)
	if (rec.systemInstruction && typeof rec.systemInstruction === "object") {
		const si = rec.systemInstruction as Record<string, unknown>;
		if (Array.isArray(si.parts)) {
			const res = patchContent(si.parts);
			if (res.changed) setProp("systemInstruction", { ...si, parts: res.value });
		}
	}
	if (Array.isArray(rec.contents)) {
		const res = patchMessageList(rec.contents);
		if (res.changed) setProp("contents", res.value);
	}

	return { payload: clone ?? payload, changed: anyChanged, categories: [...categories] };
}

function recordCategories(cats: readonly PatchCategory[]): void {
	for (const c of cats) stats[c]++;
}

function stripContentLengthHeader(headers: HeadersInit | undefined): HeadersInit | undefined {
	if (!headers) return headers;
	if (headers instanceof Headers) {
		if (!headers.has("content-length")) return headers;
		const next = new Headers(headers);
		next.delete("content-length");
		return next;
	}
	if (Array.isArray(headers)) {
		const filtered = headers.filter(([k]) => k.toLowerCase() !== "content-length");
		return filtered.length === headers.length ? headers : filtered;
	}
	const keys = Object.keys(headers);
	const clKey = keys.find(k => k.toLowerCase() === "content-length");
	if (!clKey) return headers;
	const next: Record<string, string> = {};
	for (const k of keys) {
		if (k.toLowerCase() !== "content-length") next[k] = (headers as Record<string, string>)[k]!;
	}
	return next;
}

/**
 * Patch a JSON `fetch` body string ONLY when it contains an exact multi-word signature.
 * Returns null if untouched (zero JSON parsing in the common path).
 */
export function patchFetchBodyString(body: string): { body: string; categories: PatchCategory[] } | null {
	if (!body) return null;
	let hit = false;
	for (let i = 0; i < FETCH_FAST_SIGNATURES.length; i++) {
		if (body.includes(FETCH_FAST_SIGNATURES[i]!)) {
			hit = true;
			break;
		}
	}
	if (!hit) return null;
	const parsed = JSON.parse(body) as unknown;
	const res = patchProviderPayload(parsed);
	if (!res.changed) return null;
	return { body: JSON.stringify(res.payload), categories: res.categories };
}

function installFetchInterceptor(): void {
	try {
		const current = globalThis.fetch as (typeof globalThis.fetch & { [FETCH_PATCH_MARKER]?: boolean }) | undefined;
		if (typeof current !== "function") return;
		if (current[FETCH_PATCH_MARKER]) {
			fetchHookInstalled = true;
			return;
		}
		const origFetch = current;
		const wrapped = function patchedFetch(
			this: unknown,
			input: RequestInfo | URL,
			init?: RequestInit,
		): Promise<Response> {
			if (enabled && init && typeof init.body === "string") {
				try {
					const patched = patchFetchBodyString(init.body);
					if (patched) {
						recordCategories(patched.categories);
						const nextInit: RequestInit = {
							...init,
							body: patched.body,
							...(init.headers ? { headers: stripContentLengthHeader(init.headers) } : {}),
						};
						return origFetch.call(this, input, nextInit);
					}
				} catch {
					// Never break outgoing requests on malformed JSON or unusual payloads
				}
			}
			return origFetch.call(this, input, init);
		} as typeof globalThis.fetch & { [FETCH_PATCH_MARKER]?: boolean };
		wrapped[FETCH_PATCH_MARKER] = true;
		globalThis.fetch = wrapped;
		fetchHookInstalled = true;
	} catch {
		fetchHookInstalled = false;
	}
}

interface PluginAPI {
	on(event: string, handler: (...args: unknown[]) => unknown): void;
	registerCommand(
		name: string,
		options: {
			description?: string;
			handler: (args: string, ctx: { ui?: { notify?: (msg: string, level?: string) => void } }) => Promise<void> | void;
		},
	): void;
}

export default function ompZhTitle(pi: PluginAPI): void {
	const cfg = readConfig();
	enabled = cfg.enabled !== false;

	installFetchInterceptor();

	pi.on("before_provider_request", (event: unknown) => {
		if (!enabled || !event || typeof event !== "object") return undefined;
		const ev = event as { payload?: unknown };
		if (!ev.payload) return undefined;
		try {
			const res = patchProviderPayload(ev.payload);
			if (res.changed) {
				recordCategories(res.categories);
				return res.payload;
			}
		} catch {
			// Never break outgoing provider requests on unexpected shapes
		}
		return undefined;
	});

	pi.registerCommand("zh-title", {
		description: "控制 AI 总结会话标题、空闲回顾与记忆生成时使用简体中文 (/zh-title on|off|status)",
		handler: async (args, ctx) => {
			const sub = args.trim().split(/\s+/)[0]?.toLowerCase() ?? "status";
			const notify = (msg: string) => ctx?.ui?.notify?.(msg, "info");

			if (sub === "on" || sub === "enable") {
				enabled = true;
				writeConfig({ enabled: true });
				notify("已开启：会话标题、空闲回顾（recap）与记忆提取/整理均将使用简体中文（不影响主对话提示词与缓存）");
				return;
			}
			if (sub === "off" || sub === "disable") {
				enabled = false;
				writeConfig({ enabled: false });
				notify("已关闭：恢复 oh-my-pi 原版英文标题/回顾/记忆提示词");
				return;
			}
			const total = stats.title + stats.recap + stats.memory;
			notify(
				[
					`中文标题 / 回顾 / 记忆：${enabled ? "已开启" : "已关闭"}`,
					`本次会话已注入次数：${total}（标题 ${stats.title} / 回顾 ${stats.recap} / 记忆 ${stats.memory}）`,
					`注入通道：before_provider_request（标题、recap）+ fetch 签名拦截（${fetchHookInstalled ? "已挂载" : "未挂载"}：内置记忆、Mnemopi、Sharpshooter、tiny 标题）`,
					`说明：若 Mnemopi 在独立 store-worker 线程中执行请求，该线程拥有独立 globalThis.fetch；其余主进程记忆后端均已覆盖。`,
					`用法：/zh-title on | off | status`,
				].join("\n"),
			);
		},
	});
}
