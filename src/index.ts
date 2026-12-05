import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { fileURLToPath } from "node:url";
import { bootstrap } from "./bootstrapper.js";
import { loadConfig } from "./config.js";
import { EOSAuth } from "./egs-auth/index.js";
import {
  RocketLeague,
  type PlayerProfileResult,
  type PlayerSkillData,
} from "./rl/index.js";
import logger from "./session-logger.js";
import { VersionConfiguration } from "./rl/versionconfig.js";

const AUTH_BRIDGE_URL = process.env.AUTH_BRIDGE_URL;
const AUTH_BRIDGE_SECRET = process.env.AUTH_BRIDGE_SECRET;

if (!AUTH_BRIDGE_URL || !AUTH_BRIDGE_SECRET) {
  throw new Error("Missing AUTH_BRIDGE_URL or AUTH_BRIDGE_SECRET");
}

async function bridgeRequest(
  method: "GET" | "POST",
  refreshToken?: string,
) {
  const response = await fetch(AUTH_BRIDGE_URL!, {
    method,
    headers: {
      Authorization: `Bearer ${AUTH_BRIDGE_SECRET}`,
      ...(method === "POST"
        ? { "Content-Type": "application/json" }
        : {}),
    },
    ...(method === "POST"
      ? { body: JSON.stringify({ refresh_token: refreshToken }) }
      : {}),
  });

  if (!response.ok) {
    throw new Error(`Cloudflare auth bridge returned HTTP ${response.status}`);
  }

  return response.json() as Promise<{
    refresh_token?: string | null;
    success?: boolean;
  }>;
}

async function saveRefreshToken(refreshToken: string) {
  await bridgeRequest("POST", refreshToken);
  logger.log("authentication", "Refresh token saved to Cloudflare D1");
}

async function initializeAuth() {
  const auth = new EOSAuth();

  auth.onRefreshTokenUpdate((refresh) => {
    void saveRefreshToken(refresh).catch((error) => {
      logger.log(
        "authentication",
        "Failed to save refresh token: " + String(error),
        "error",
      );
    });
  });

  logger.log("initializeAuth", "Loading refresh token from Cloudflare D1");

  const stored = await bridgeRequest("GET");
  const refreshToken = stored.refresh_token;

  if (typeof refreshToken === "string" && refreshToken.length > 0) {
    logger.log("initializeAuth", "Restoring Epic authentication");
    await auth.refresh(refreshToken);
  } else {
    logger.log("initializeAuth", "Auth bootstrap required");
  }

  setInterval(() => {
    if (auth.exists()) {
      logger.log("authentication", "Automatic authentication refresh");
      void auth.refresh().catch((error) => {
        logger.log(
          "authentication",
          "Automatic refresh failed: " + String(error),
          "error",
        );
      });
    }
  }, 60 * 60 * 1000);

  return auth;
}

const { port, password, rlVersion } = loadConfig();

const auth = await initializeAuth();
const versioning = new VersionConfiguration(rlVersion);
const rocketLeague = new RocketLeague(auth, versioning);

const app = new Hono();

app.get("/", (c) =>
  c.html(
    `<h1>mmr-api-v2</h1><p>check out the <a href="//github.com/Kalilamodow/mmr-api-v2">github</a></p>`,
  ),
);

app.get("/healthz", (c) => c.json({ status: "ok" }));

app.get(
  "/webadmin/*",
  serveStatic({
    root: fileURLToPath(new URL("./", import.meta.url)),
    rewriteRequestPath: (p) => p.replace("/webadmin/", "/webadmin/dist/"),
  }),
);

const passwordHeaderCheck = `Basic ${btoa(`:${password}`)}`;

app.use(
  "/webadmin/api/*",
  createMiddleware(async (c, next) => {
    if (c.req.header("Authorization") !== passwordHeaderCheck) {
      c.status(403);
      return c.text("forbidden");
    }

    await next();
  }),
);

app.get("/webadmin/api/stats", (c) => {
  return c.json({
    bootstrapped: auth.exists(),
  });
});

app.get("/webadmin/api/currentauth", (c) => {
  if (!auth.exists()) {
    return c.json({ auth: null });
  }

  return c.json({
    auth: auth.get(),
  });
});

app.get("/webadmin/api/refreshAuth", async (c) => {
  logger.log("admin api", "Manual authentication refresh requested");
  await auth.refresh();
  return c.text("");
});

app.get("/webadmin/api/bootstrap", (c) => {
  return bootstrap(auth);
});

app.get("/webadmin/api/logs", (c) => {
  return c.json({ logs: logger.getLogs() });
});

app.get("/warm-up", async (c) => {
  await rocketLeague.wake();
  return c.json({ status: "ok" });
});

function muToMMR(mu: number) {
  return Math.ceil(mu * 20 + 100);
}

function skillResponse(skill: PlayerSkillData | null) {
  if (skill === null) return { playlists: null };

  return {
    playlists: skill.Skills.map((sk) => ({
      id: sk.Playlist,
      mmr: muToMMR(sk.Mu),
      tier: sk.Tier,
      division: sk.Division,
    })),
  };
}

app.get("/get-skills", async (c) => {
  const playerId = c.req.query("playerId");

  if (playerId === undefined) {
    return c.json({ error: "No player id specified" });
  }

  try {
    const skill = await rocketLeague.getPlayerSkill(playerId);
    return c.json(skillResponse(skill));
  } catch (error) {
    console.error(error);
    return c.json({ error: (error as Error).message });
  }
});

function profileResponse(profile: PlayerProfileResult | null) {
  if (profile === null) return null;

  const player = profile.PlayerData[0];

  return {
    id: player.PlayerID,
    name: player.PlayerName,
    state: player.PresenceState,
  };
}

app.get("/get-profile", async (c) => {
  const playerId = c.req.query("playerId");

  if (playerId === undefined) {
    return c.json({ error: "No player id specified" });
  }

  try {
    const profile = await rocketLeague.getPlayerProfile(playerId);
    return c.json(profileResponse(profile));
  } catch (error) {
    console.error(error);
    return c.json({ error: (error as Error).message });
  }
});

app.get("/player-id-to-epic-name", async (c) => {
  const playerId = c.req.query("playerId");

  if (playerId === undefined) {
    return c.json({ error: "No player id specified" });
  }

  try {
    const club = await rocketLeague.getPlayerClubDetails(playerId);

    if (club === null || club.ClubDetails === undefined) {
      return c.json({ name: null });
    }

    const foundPlayer = club.ClubDetails.Members.find(
      (m) => m.PlayerID === playerId,
    );

    if (foundPlayer === undefined) {
      throw new Error("Player is not part of their own club.");
    }

    return c.json({ name: foundPlayer.EpicPlayerName });
  } catch (error) {
    console.error(error);
    return c.json({ error: (error as Error).message });
  }
});

serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`Running on ${info.address}:${info.port}`);
  },
);
