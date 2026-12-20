import {
  createCredentialRepository,
  createDatabase,
  createGameRepository,
  createProfileRepository,
} from "@neurochess/database";

import { createAnalysisService } from "./analysis/service.js";
import { buildApp } from "./app.js";
import { createAccountAuth } from "./auth/service.js";
import { createAuthEmailSender } from "./auth/smtp.js";
import { createCredentialCipher } from "./credentials/crypto.js";
import { createCredentialService } from "./credentials/service.js";
import { EnvironmentValidationError, parseApiEnvironment } from "./env.js";
import { createGameService } from "./games/service.js";
import { createGuestService } from "./guests/service.js";
import { loadRootEnvironment } from "./load-root-environment.js";
import { createLoggerOptions } from "./logger.js";
import { monitorGameRepository } from "./monitoring/game-repository.js";
import { createOperations } from "./monitoring/operations.js";
import { createProfileService } from "./profiles/service.js";
import { createAnthropicAdapter } from "./providers/anthropic.js";
import { createGoogleAdapter } from "./providers/google.js";
import { createProviderModelService } from "./providers/model-service.js";
import { createOpenAiAdapter } from "./providers/openai.js";
import { createOpenRouterAdapter } from "./providers/openrouter.js";
import { createRoomEvents } from "./realtime/room-events.js";
import { createRoomService } from "./rooms/service.js";
import { createShutdown } from "./shutdown.js";

async function main(): Promise<void> {
  loadRootEnvironment();
  const environment = parseApiEnvironment(process.env);
  const database = createDatabase(environment.DATABASE_URL);
  const operations = createOperations();
  const repository = monitorGameRepository(createGameRepository(database), operations);
  const roomEvents = createRoomEvents();
  const guests = createGuestService(repository, environment.GUEST_SESSION_TTL_SECONDS);
  const aiAdapters = {
    openai: createOpenAiAdapter(),
    anthropic: createAnthropicAdapter(),
    google: createGoogleAdapter(),
    openrouter: createOpenRouterAdapter(),
  };
  const credentialCipher =
    environment.CREDENTIAL_ENCRYPTION_KEY_ID && environment.CREDENTIAL_ENCRYPTION_KEY
      ? createCredentialCipher({
          keyId: environment.CREDENTIAL_ENCRYPTION_KEY_ID,
          key: environment.CREDENTIAL_ENCRYPTION_KEY,
        })
      : undefined;
  const app = await buildApp({
    operations,
    logger: createLoggerOptions(environment.LOG_LEVEL),
    readiness: database,
    analysis: createAnalysisService(repository),
    webOrigin: environment.WEB_ORIGIN,
    ...(environment.TRUSTED_PROXY_IP ? { trustedProxyIp: environment.TRUSTED_PROXY_IP } : {}),
    auth: createAccountAuth(
      database,
      environment,
      createAuthEmailSender(environment, operations),
      roomEvents,
    ),
    profiles: createProfileService(createProfileRepository(database)),
    credentials: createCredentialService(createCredentialRepository(database), credentialCipher),
    rooms: createRoomService(repository, roomEvents),
    roomEvents,
    providerApi: {
      models: createProviderModelService(repository, {
        aiAdapters,
        operations,
        ...(credentialCipher ? { credentialCipher } : {}),
      }),
      guests,
    },
    gameApi: {
      games: createGameService(repository, {
        operations,
        roomEvents,
        nodeEnv: environment.NODE_ENV,
        sandboxEnabled: environment.SANDBOX_ENABLED,
        ...(credentialCipher ? { credentialCipher } : {}),
        aiAdapters,
      }),
      guests,
    },
  });

  const shutdown = createShutdown({
    closeServer: () => app.close(),
    closeDatabase: () => database.close(),
    onTimeout() {
      app.log.fatal("API shutdown deadline exceeded");
      process.exit(1);
    },
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, "Shutting down API");
      void shutdown().catch(() => {
        process.exitCode = 1;
      });
    });
  }

  try {
    await app.listen({ host: environment.API_HOST, port: environment.API_PORT });
  } catch (error: unknown) {
    app.log.fatal({ err: error }, "API failed to start");
    await shutdown();
    throw error;
  }
}

void main().catch((error: unknown) => {
  const message =
    error instanceof EnvironmentValidationError ? error.message : "The API could not be started.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
