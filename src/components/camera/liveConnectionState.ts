export type LiveTransport = "webrtc" | "hls" | "iframe";
export type LivePhase = "connecting" | "playing" | "reconnecting" | "failed" | "external";
export type LiveConnectionState = { key: string; generation: number; transport: LiveTransport; phase: LivePhase };
export type LiveConnectionAction =
  | { type: "configure"; key: string; transport: LiveTransport }
  | { type: "transport"; transport: LiveTransport; generation: number }
  | { type: "phase"; phase: LivePhase; generation: number };

export function initialLiveConnection(key: string, transport: LiveTransport): LiveConnectionState {
  return { key, generation: 0, transport, phase: transport === "iframe" ? "external" : "connecting" };
}

export function liveConnectionReducer(state: LiveConnectionState, action: LiveConnectionAction): LiveConnectionState {
  if (action.type === "configure") {
    return action.key === state.key ? state : { ...initialLiveConnection(action.key, action.transport), generation: state.generation + 1 };
  }
  if (action.generation !== state.generation) return state;
  if (action.type === "transport") {
    return action.transport === state.transport ? state : { ...initialLiveConnection(state.key, action.transport), generation: state.generation + 1 };
  }
  return state.phase === action.phase ? state : { ...state, phase: action.phase };
}
