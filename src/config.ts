import type { VersionConfigData } from "./rl/versionconfig.js";

type Configuration = {
  password: string;
  port: number;
  rlVersion: VersionConfigData;
};

function required(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

export function loadConfig(): Configuration {
  return {
    password: required("WEBADMIN_PASSWORD"),
    port: Number(process.env.PORT || 3000),
    rlVersion: {
      featureSet: required("RL_FEATURE_SET"),
      buildId: required("RL_BUILD_ID"),
      buildSecret: required("RL_BUILD_SECRET"),
    },
  };
}
