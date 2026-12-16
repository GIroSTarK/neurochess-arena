import {
  type AiGameConfiguration,
  type AiParameters,
  aiParametersSchema,
  type AiProvider,
  type AiSeat,
  type ChessColor,
  type GameConfiguration,
  type ModelDescriptor,
  type ProviderFailure,
} from "@neurochess/contracts";

export type ParameterDraft = Record<keyof AiParameters, string>;
export const emptyParameters = (): ParameterDraft => ({
  temperature: "",
  reasoningEffort: "",
  maxOutputTokens: "",
});

export type SetupIssue =
  | ProviderFailure
  | { code: "unavailable" | "access" | "key_format" | "creation_uncertain" | "rate_limited" };

export interface SeatSetupState {
  readonly provider: AiProvider;
  readonly keyReady: boolean;
  readonly keyEpoch: number;
  readonly credential: string;
  readonly candidate: AiSeat | null;
  readonly discovery: "idle" | "loading" | "loaded" | "error";
  readonly models: readonly ModelDescriptor[];
  readonly modelId: string;
  readonly parameters: ParameterDraft;
  readonly issue: SetupIssue | null;
}

export interface SetupState {
  readonly mode: AiGameConfiguration["mode"];
  readonly humanColor: ChessColor;
  readonly seats: Readonly<Record<ChessColor, SeatSetupState>>;
  readonly phase: "checking" | "editing" | "creating" | "conflict" | "unavailable" | "handed-off";
  readonly existingGameId: string | null;
  readonly existingConfiguration: GameConfiguration | null;
  readonly unconfirmedStart: boolean;
  readonly issue: SetupIssue | null;
}

export function emptySeat(provider: AiProvider, keyEpoch = 0): SeatSetupState {
  return {
    provider,
    keyReady: false,
    keyEpoch,
    credential: "session",
    candidate: null,
    discovery: "idle",
    models: [],
    modelId: "",
    parameters: emptyParameters(),
    issue: null,
  };
}

export function candidateParameters(candidate: AiSeat, model: ModelDescriptor): ParameterDraft {
  const supported = model.capabilities.parameters;
  const { temperature, reasoningEffort, maxOutputTokens } = candidate.parameters;
  return {
    temperature: supported.temperature ? (temperature?.toString() ?? "") : "",
    maxOutputTokens: supported.maxOutputTokens ? (maxOutputTokens?.toString() ?? "") : "",
    reasoningEffort:
      reasoningEffort && supported.reasoningEffort?.values.includes(reasoningEffort)
        ? reasoningEffort
        : "",
  };
}

export function restoreCandidate(candidate: AiSeat | null, models: readonly ModelDescriptor[]) {
  if (!candidate) return {};
  const model = models.find((item) => item.id === candidate.modelId);
  if (!model || model.capabilities.moveGeneration === "unsupported") return {};
  const parameters = candidateParameters(candidate, model);
  // Dropping a previously configured value requires an explicit model choice.
  if (
    Object.keys(candidate.parameters).some((name) => parameters[name as keyof AiParameters] === "")
  ) {
    return {};
  }
  return { candidate: null, modelId: model.id, parameters };
}

export function selectedModel(seat: SeatSetupState): ModelDescriptor | undefined {
  return seat.models.find((model) => model.id === seat.modelId && model.provider === seat.provider);
}

export function parameterErrors(seat: SeatSetupState): (keyof AiParameters)[] {
  const capabilities = selectedModel(seat)?.capabilities.parameters;
  if (!capabilities) return [];
  return (Object.keys(seat.parameters) as (keyof AiParameters)[]).filter((name) => {
    const value = seat.parameters[name];
    const capability = capabilities[name];
    if (value === "" || capability === null) return false;
    if (name === "reasoningEffort") {
      return !capabilities.reasoningEffort?.values.includes(value);
    }
    const range = capabilities[name];
    const number = Number(value);
    return (
      !range ||
      !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
      !Number.isFinite(number) ||
      number < range.min ||
      number > range.max ||
      (name === "maxOutputTokens" && !Number.isSafeInteger(number))
    );
  });
}

export function configuredSeat(seat: SeatSetupState): AiSeat | null {
  const model = selectedModel(seat);
  if (
    !seat.keyReady ||
    seat.discovery !== "loaded" ||
    !model ||
    model.capabilities.moveGeneration === "unsupported" ||
    parameterErrors(seat).length > 0
  ) {
    return null;
  }
  const parameters: AiParameters = {};
  const supported = model.capabilities.parameters;
  if (supported.temperature && seat.parameters.temperature !== "") {
    parameters.temperature = Number(seat.parameters.temperature);
  }
  if (supported.reasoningEffort && seat.parameters.reasoningEffort !== "") {
    parameters.reasoningEffort = seat.parameters.reasoningEffort;
  }
  if (supported.maxOutputTokens && seat.parameters.maxOutputTokens !== "") {
    parameters.maxOutputTokens = Number(seat.parameters.maxOutputTokens);
  }
  if (!aiParametersSchema.safeParse(parameters).success) return null;
  return { type: "ai", provider: seat.provider, modelId: model.id, parameters };
}

export function validateSetup(
  state: SetupState,
):
  | { configuration: AiGameConfiguration; blockingColor: null }
  | { configuration: null; blockingColor: ChessColor } {
  if (state.mode === "ai_vs_human") {
    const aiColor = state.humanColor === "white" ? "black" : "white";
    const ai = configuredSeat(state.seats[aiColor]);
    if (!ai) return { configuration: null, blockingColor: aiColor };
    return {
      configuration: {
        mode: "ai_vs_human",
        seats:
          state.humanColor === "white"
            ? { white: { type: "human" }, black: ai }
            : { white: ai, black: { type: "human" } },
      },
      blockingColor: null,
    };
  }
  const white = configuredSeat(state.seats.white);
  if (!white) return { configuration: null, blockingColor: "white" };
  const black = configuredSeat(state.seats.black);
  if (!black) return { configuration: null, blockingColor: "black" };
  return { configuration: { mode: "ai_vs_ai", seats: { white, black } }, blockingColor: null };
}

export function setupConfiguration(state: SetupState): AiGameConfiguration | null {
  return validateSetup(state).configuration;
}
