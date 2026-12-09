import type {
  CreateVitnaOptions,
  JsonSchema,
  RequestOptions,
  Vitna,
  VitnaIntelligence,
  VitnaSearch,
  VitnaUnblocker,
} from "./index.mjs";

export type VitnaToolName =
  | "vitna_search"
  | "vitna_answer"
  | "vitna_serp"
  | "vitna_similar"
  | "vitna_read_page"
  | "vitna_extract"
  | "vitna_research"
  | "vitna_verify_claim"
  | "vitna_entity_dossier"
  | "vitna_parse_document"
  | "vitna_contents"
  | "vitna_scrape"
  | "vitna_unblock"
  | "vitna_market_prices";

export declare const VITNA_TOOL_NAMES: readonly VitnaToolName[];

export interface JsonSchemaObject extends JsonSchema {
  type: "object";
  additionalProperties?: boolean;
  required?: string[];
  properties: Record<string, Record<string, unknown>>;
}

export interface VitnaTool {
  name: VitnaToolName;
  description: string;
  parameters: JsonSchemaObject;
  execute(args?: Record<string, unknown>, request?: RequestOptions): Promise<unknown>;
}

export interface CreateVitnaToolsOptions extends CreateVitnaOptions {
  web?: Vitna;
  search?: VitnaSearch;
  unblocker?: VitnaUnblocker;
  intelligence?: VitnaIntelligence;
  tools?: readonly VitnaToolName[];
  include?: readonly VitnaToolName[];
}

export interface OpenAIChatToolDefinition {
  type: "function";
  function: {
    name: VitnaToolName;
    description: string;
    parameters: JsonSchemaObject;
  };
}

export type OpenAIFunctionTool = OpenAIChatToolDefinition;

export interface OpenAIResponsesToolDefinition {
  type: "function";
  name: VitnaToolName;
  description: string;
  parameters: JsonSchemaObject;
}

export interface AnthropicToolDefinition {
  name: VitnaToolName;
  description: string;
  input_schema: JsonSchemaObject;
}

export type AnthropicTool = AnthropicToolDefinition;

export interface McpToolDefinition {
  name: VitnaToolName;
  description: string;
  inputSchema: JsonSchemaObject;
}

export interface VercelAIToolDefinition<TSchema = JsonSchemaObject> {
  description: string;
  inputSchema: TSchema;
  parameters: TSchema;
  execute(args: Record<string, unknown>, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
}

export type VercelAITool<TSchema = JsonSchemaObject> = VercelAIToolDefinition<TSchema>;

export type ToolExecutionResult =
  | { ok: true; name: VitnaToolName; data: unknown }
  | { ok: false; name: string; error: { code: string; message: string; status?: number; requestId?: string } };

export interface OpenAIChatToolCall {
  id: string;
  type?: "function";
  function: {
    name: string;
    arguments: string | Record<string, unknown>;
  };
}

export interface OpenAIResponsesToolCall {
  call_id: string;
  name: string;
  arguments: string | Record<string, unknown>;
}

export interface OpenAIChatToolResultMessage {
  role: "tool";
  tool_call_id: string;
  name: string;
  content: string;
}

export interface OpenAIResponsesToolOutput {
  type: "function_call_output";
  call_id: string;
  output: string;
}

export interface AnthropicToolUseBlock {
  id: string;
  type?: "tool_use";
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: true;
}

export declare function createVitnaTools(options?: CreateVitnaToolsOptions): VitnaTool[];
export declare function toOpenAITools(tools: readonly VitnaTool[]): OpenAIChatToolDefinition[];
export declare function toOpenAIResponsesTools(tools: readonly VitnaTool[]): OpenAIResponsesToolDefinition[];
export declare function toAnthropicTools(tools: readonly VitnaTool[]): AnthropicToolDefinition[];
export declare function toMcpTools(tools: readonly VitnaTool[]): McpToolDefinition[];
export declare function toVercelAITools<TSchema = JsonSchemaObject>(
  tools: readonly VitnaTool[],
  options?: { jsonSchema?: (schema: JsonSchemaObject) => TSchema },
): Record<string, VercelAIToolDefinition<TSchema>>;
export declare function executeToolCall(
  tools: readonly VitnaTool[],
  name: string,
  args?: Record<string, unknown> | string,
  request?: RequestOptions,
): Promise<ToolExecutionResult>;
export declare function executeOpenAIToolCall(
  tools: readonly VitnaTool[],
  toolCall: OpenAIChatToolCall,
  request?: RequestOptions,
): Promise<OpenAIChatToolResultMessage>;
export declare function executeOpenAIToolCall(
  tools: readonly VitnaTool[],
  toolCall: OpenAIResponsesToolCall,
  request?: RequestOptions,
): Promise<OpenAIResponsesToolOutput>;
export declare function executeAnthropicToolUse(
  tools: readonly VitnaTool[],
  toolUse: AnthropicToolUseBlock,
  request?: RequestOptions,
): Promise<AnthropicToolResultBlock>;
