import type { EOSAuth } from "../egs-auth/index.js";
import logger from "../session-logger.js";
import { generatePsySig } from "./psysig.js";
import type { VersionConfiguration } from "./versionconfig.js";

export type PsynetAuth = {
  IsLastChanceAuthBan: boolean;
  SessionID: string;
  VerifiedPlayerName: string;
  UseWebSocket: true;
  PerConURL: "wss://ws.rlpp.psynet.gg/ws/gc?PsyConnectionType=Player";
  PerConURLv2: "wss://ws.rlpp.psynet.gg/ws/gc2";
  PsyToken: string;
};

export async function loginToPsynet(
  auth: EOSAuth,
  versioning: VersionConfiguration,
): Promise<PsynetAuth> {
  const credentials = auth.get();
  const version = versioning.get();

  const body = {
    Platform: "Epic",
    PlayerName: "",
    PlayerID: credentials.accountId,
    Language: "INT",
    AuthTicket: credentials.accessToken,
    BuildRegion: "",
    FeatureSet: version.featureSet,
    Device: "PC",
    bSkipAuth: false,
    bSetAsPrimaryAccount: true,
    EpicAuthTicket: credentials.accessToken,
    EpicAccountID: credentials.accountId,
    LocalFirstPlayerID: `Epic|${credentials.accountId}|0`,
  };

  const response = await fetch(
    "https://api.rlpp.psynet.gg/rpc/Auth/AuthPlayer/v2",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        PsyBuildID: version.buildId,
        PsyRequestID: "PsyNetMessage_X_1",
        PsySig: generatePsySig(JSON.stringify(body)),
        PsyEnvironment: "Prod",
        "User-Agent":
          "RL Win/260918.75141.528314 gzip (x86_64-pc-win32) curl-7.67.0 Schannel",
        PsyBuildSecret: version.buildSecret,
      },
      body: JSON.stringify(body),
    },
  );

  const json:
    | { Result: PsynetAuth }
    | { Error: { Type: string; Message: string } } =
    await response.json();

  if ("Result" in json) {
    return json.Result;
  }

  if (
    json.Error.Type === "ThirdPartyError" ||
    json.Error.Type === "AccessDenied"
  ) {
    logger.log(
      "loginToPsynet",
      `got refreshable error (${json.Error.Type}). refreshing.`,
      "warn",
    );

    await auth.refresh();
    return loginToPsynet(auth, versioning);
  }

  logger.log("loginToPsynet", "psynet error:" + JSON.stringify(json), "error");
  throw new Error("psynet error:" + JSON.stringify(json));
}
