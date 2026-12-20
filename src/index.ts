/**
 * omp-zh-title — Zero-patch plugin that instructs oh-my-pi's session title summarizer
 * to always generate session titles in Simplified Chinese (简体中文).
 *
 * Uses the official `before_provider_request` extension hook:
 * - Preserves default `fork` title mode, card icons (`nf+emoji`/`emoji`), ASCII card code,
 *   and main conversation prompt caching.
 * - Strictly touches ONLY requests containing `<title-request>...</title-request>` or the
 *   `title-system.md` prompt signature — ZERO impact on normal chat/coding prompts.
 * - Runtime control: `/zh-title [on|off|status]`.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CONFIG_PATH = path.join(os.homedir(), ".omp", "zh-title.json");

const TITLE_FORK_CLOSE_TAG = "</title-request>";
const TITLE_FORK_OPEN_TAG = "<title-request>";
const TITLE_SYSTEM_SIGNATURE = "You are a title function for a coding agent.";
const TITLE_SYSTEM_ANCHOR = "Title rules:";

const ZH_TITLE_RULE =
	"- Title language: ALWAYS write the session title text in Simplified Chinese (简体中文). Keep any `code` attribute as 1-6 ASCII letters/digits and keep `nf`/`emoji` icons unchanged.";
const ZH_SYSTEM_RULE =
	"- Language: ALWAYS write the `<title>` text in Simplified Chinese (简体中文).";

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
let patchedCount = 0;

/** Inject the single Chinese-title instruction into a prompt string if it is a title request. */
export function patchTitlePromptText(text: string): { text: string; changed: boolean } {
	if (!text) return { text, changed: false };
	// Already injected? Keep idempotent.
	if (text.includes(ZH_TITLE_RULE) || text.includes(ZH_SYSTEM_RULE)) {
		return { text, changed: false };
	}

	// Case 1: Default `fork` mode (`prompts/system/title-fork.md`)
	if (text.includes(TITLE_FORK_OPEN_TAG) && text.includes(TITLE_FORK_CLOSE_TAG)) {
		const idx = text.lastIndexOf(TITLE_FORK_CLOSE_TAG);
		return {
			text: `${text.slice(0, idx)}${ZH_TITLE_RULE}\n${text.slice(idx)}`,
			changed: true,
		};
	}

	// Case 2: Online `tiny` mode (`prompts/system/title-system.md`)
	if (text.includes(TITLE_SYSTEM_SIGNATURE)) {
		const idx = text.indexOf(TITLE_SYSTEM_ANCHOR);
		if (idx !== -1) {
			const insertAt = idx + TITLE_SYSTEM_ANCHOR.length;
			return {
				text: `${text.slice(0, insertAt)}\n${ZH_SYSTEM_RULE}${text.slice(insertAt)}`,
				changed: true,
			};
		}
		return {
			text: `${text.trimEnd()}\n\n${ZH_SYSTEM_RULE}`,
			changed: true,
		};
	}

	return { text, changed: false };
}

/**
 * Non-destructively clone and patch any provider request payload shape:
 * - OpenAI Chat Completions / Anthropic Messages (`messages[].content`)
 * - OpenAI Responses API / Codex (`input[].content`)
 * - Google Gemini / Vertex (`systemInstruction.parts[]`, `contents[].parts[]`)
 * - Top-level `system` (string or block array) and `instructions` (string)
 */
export function patchProviderPayload(payload: unknown): { payload: unknown; changed: boolean } {
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		return { payload, changed: false };
	}
	const rec = payload as Record<string, unknown>;
	let clone: Record<string, unknown> | null = null;
	let anyChanged = false;

	const setProp = (k: string, v: unknown) => {
		if (!clone) clone = { ...rec };
		clone[k] = v;
		anyChanged = true;
	};

	const patchContent = (val: unknown): { value: unknown; changed: boolean } => {
		if (typeof val === "string") {
			const res = patchTitlePromptText(val);
			return { value: res.text, changed: res.changed };
		}
		if (Array.isArray(val)) {
			let arrChanged = false;
			const nextArr = val.map(item => {
				if (typeof item === "string") {
					const res = patchTitlePromptText(item);
					if (res.changed) arrChanged = true;
					return res.text;
				}
				if (item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") {
					const block = item as Record<string, unknown>;
					const res = patchTitlePromptText(block.text as string);
					if (res.changed) {
						arrChanged = true;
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
				const res = patchTitlePromptText(entry);
				if (res.changed) listChanged = true;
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
		const res = patchTitlePromptText(rec.instructions);
		if (res.changed) setProp("instructions", res.text);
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

	return { payload: clone ?? payload, changed: anyChanged };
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

	pi.on("before_provider_request", (event: unknown) => {
		if (!enabled || !event || typeof event !== "object") return undefined;
		const ev = event as { payload?: unknown };
		if (!ev.payload) return undefined;
		try {
			const res = patchProviderPayload(ev.payload);
			if (res.changed) {
				patchedCount++;
				return res.payload;
			}
		} catch {
			// Never break outgoing provider requests on unexpected shapes
		}
		return undefined;
	});

	pi.registerCommand("zh-title", {
		description: "控制 AI 总结会话标题时强制使用简体中文 (/zh-title on|off|status)",
		handler: async (args, ctx) => {
			const sub = args.trim().split(/\s+/)[0]?.toLowerCase() ?? "status";
			const notify = (msg: string) => ctx?.ui?.notify?.(msg, "info");

			if (sub === "on" || sub === "enable") {
				enabled = true;
				writeConfig({ enabled: true });
				notify("已开启：AI 总结会话标题时将使用简体中文（不影响主对话提示词与缓存）");
				return;
			}
			if (sub === "off" || sub === "disable") {
				enabled = false;
				writeConfig({ enabled: false });
				notify("已关闭：恢复 oh-my-pi 原版英文标题总结提示词");
				return;
			}
			notify(
				[
					`中文会话标题：${enabled ? "已开启" : "已关闭"}`,
					`本次会话已注入次数：${patchedCount}`,
					`注入方式：官方 before_provider_request 钩子（保留 fork 模式、卡片图标与提示缓存）`,
					`说明：若在设置中将 title.generator 改为 tiny，官方通道不触发此钩子，可改用 ~/.omp/agent/TITLE_SYSTEM.md。`,
					`用法：/zh-title on | off | status`,
				].join("\n"),
			);
		},
	});
}
