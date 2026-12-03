/**
 * LLM_PROVIDER 适配器（D9/M3）：`process.env.LLM_PROVIDER` 选实现——deepseek 默认，local 留位。
 * - DeepSeek 走 OpenAI 兼容 Chat Completions（M3 内容出境已被用户接受）；
 *   工具走注册表统一 tools 数组透传（M6）。
 * - D5：API key 只从 env 读，绝不落库。
 * - D4：agent 自治错误码 llm-timeout / llm-error（两层互不重试对方）。
 */
export type ChatRole = "system" | "user" | "assistant" | "tool";

/** LLM 侧工具调用（入参 unknown：运行时校验在工具层/注册表） */
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

/** 注册表 toToolsArray() 产物（MCP tool schema 同构）：透传给 provider 的 tools 参数 */
export interface LlmTool {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** assistant 消息携带：上一轮工具调用（回传 tool_calls） */
  toolCalls?: ToolCall[];
  /** tool 消息携带：对应哪次调用 */
  toolCallId?: string;
}

export interface LLMResponse {
  text: string;
  toolCalls?: ToolCall[];
}

export interface LLMProvider {
  chat(messages: ChatMessage[], tools?: LlmTool[]): Promise<LLMResponse>;
}

/** D4：llm-error（上游业务/协议错误） */
export class LLMError extends Error {
  readonly code = "llm-error" as const;
}

/** D4：llm-timeout（超时；agent 自治重试/降级主体，本轮抛出不自动重试） */
export class LLMTimeoutError extends Error {
  readonly code = "llm-timeout" as const;
}

export const DEEPSEEK_CHAT_URL = "https://api.deepseek.com/chat/completions";
export const DEFAULT_MODEL = "deepseek-chat";
const DEFAULT_TIMEOUT_MS = 60_000;

export type FetchLike = typeof fetch;

export interface CreateLLMOptions {
  /** 测试注入 env（缺省 process.env）；LLM_PROVIDER / DEEPSEEK_API_KEY / DEEPSEEK_MODEL */
  env?: Record<string, string | undefined>;
  /** 测试注入 fake fetch（沿用 ilink fakeFetch 模式）；缺省全局 fetch */
  fetchImpl?: FetchLike;
  apiKey?: string;
  model?: string;
  requestTimeoutMs?: number;
}

export function createLLMProvider(opts: CreateLLMOptions = {}): LLMProvider {
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const providerName = env.LLM_PROVIDER ?? "deepseek";
  switch (providerName) {
    case "deepseek":
      return new DeepSeekProvider({
        apiKey: opts.apiKey ?? env.DEEPSEEK_API_KEY ?? "",
        model: opts.model ?? env.DEEPSEEK_MODEL ?? DEFAULT_MODEL,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        requestTimeoutMs: opts.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
    case "local":
      // M3：本地留位（Ollama 等），首版不实现
      throw new LLMError("LLM_PROVIDER=local 未实现（本地模型留位，见 ADR-0003 M3）");
    default:
      throw new LLMError(`未知 LLM_PROVIDER: ${providerName}`);
  }
}

interface DeepSeekOptions {
  apiKey: string;
  model: string;
  fetchImpl?: FetchLike;
  requestTimeoutMs: number;
}

class DeepSeekProvider implements LLMProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: FetchLike;
  private readonly requestTimeoutMs: number;

  constructor(opts: DeepSeekOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.requestTimeoutMs = opts.requestTimeoutMs;
  }

  async chat(messages: ChatMessage[], tools?: LlmTool[]): Promise<LLMResponse> {
    if (!this.apiKey) {
      // D5：key 只从 env 读；此处缺失即拒绝（绝不落库/打日志明文）
      throw new LLMError("DEEPSEEK_API_KEY 未配置（key 只从 env 读，绝不落库）");
    }
    const body = {
      model: this.model,
      messages: messages.map(renderMessage),
      ...(tools && tools.length > 0 ? { tools } : {}),
    };
    let res: Response;
    try {
      res = await this.fetchImpl(DEEPSEEK_CHAT_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new LLMTimeoutError(`DeepSeek 请求超时（>${this.requestTimeoutMs}ms），稍后重试（D4 agent 自治）`);
      }
      throw err;
    }
    if (!res.ok) {
      throw new LLMError(`DeepSeek API 非 2xx：HTTP ${res.status}`);
    }
    const data = (await res.json()) as DeepSeekChatCompletion;
    const message = data.choices?.[0]?.message ?? { role: "assistant", content: "" };
    return {
      text: typeof message.content === "string" ? message.content : "",
      ...(message.tool_calls ? { toolCalls: parseToolCalls(message.tool_calls) } : {}),
    };
  }
}

/** OpenAI 兼容 message 渲染（含 tool_calls / tool 回传消息） */
function renderMessage(msg: ChatMessage): Record<string, unknown> {
  if (msg.role === "tool") {
    return { role: "tool", tool_call_id: msg.toolCallId ?? "", content: msg.content };
  }
  if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: msg.content,
      tool_calls: msg.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: JSON.stringify(tc.input ?? null) },
      })),
    };
  }
  return { role: msg.role, content: msg.content };
}

/** tool_calls 解析：arguments JSON 解析容错（坏 JSON 原样保留，校验在工具层） */
function parseToolCalls(calls: Array<{
  id?: string;
  function?: { name?: string; arguments?: unknown };
}>): ToolCall[] {
  return calls.map((tc, i) => {
    const rawArgs = tc.function?.arguments;
    let input: unknown = rawArgs;
    if (typeof rawArgs === "string" && rawArgs.trim() !== "") {
      try {
        input = JSON.parse(rawArgs) as unknown;
      } catch {
        input = rawArgs; // 容错：解析失败原样透传
      }
    }
    return {
      id: tc.id ?? `call_${i}`,
      name: tc.function?.name ?? "(unknown)",
      input,
    };
  });
}

interface DeepSeekChatCompletion {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: unknown };
      }>;
    };
  }>;
}