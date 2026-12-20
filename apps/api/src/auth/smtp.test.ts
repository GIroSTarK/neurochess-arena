import { afterEach, describe, expect, it, vi } from "vitest";

import { createSmtpMailbox } from "../../test/smtp-mailbox.js";
import { parseApiEnvironment } from "../env.js";
import { createOperations } from "../monitoring/operations.js";

import { createAuthEmailSender } from "./smtp.js";

const mailboxes: Awaited<ReturnType<typeof createSmtpMailbox>>[] = [];
afterEach(async () => {
  await Promise.all(mailboxes.splice(0).map((mailbox) => mailbox.close()));
});

const base = {
  NODE_ENV: "test",
  WEB_ORIGIN: "http://localhost:5173",
  BETTER_AUTH_URL: "http://localhost:3001",
  BETTER_AUTH_SECRET: "smtp-fixture-secret-not-for-deployment",
  DATABASE_URL: "postgresql://localhost/neurochess",
};
const message = {
  to: "recipient@example.com",
  subject: "Account verification",
  text: "Open https://localhost/verify?token=test-only",
};

async function setup(reject = false, security = "none", beforeAccept?: () => Promise<void>) {
  const mailbox = await createSmtpMailbox(reject, beforeAccept);
  mailboxes.push(mailbox);
  const operations = createOperations();
  const sender = createAuthEmailSender(
    parseApiEnvironment({
      ...base,
      AUTH_EMAIL_TRANSPORT: "smtp",
      AUTH_EMAIL_FROM: "accounts@example.com",
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(mailbox.port),
      SMTP_SECURITY: security,
    }),
    operations,
  );
  return { mailbox, sender: sender!, operations };
}

describe("SMTP authentication email sender", () => {
  it("delivers the localized message to the configured SMTP server", async () => {
    const { mailbox, sender } = await setup();
    await sender.send(message);
    expect(mailbox.messages).toHaveLength(1);
    expect(mailbox.messages[0]).toContain("From: accounts@example.com");
    expect(mailbox.messages[0]).toContain("To: recipient@example.com");
    expect(mailbox.messages[0]).toContain("Subject: Account verification");
    expect(mailbox.messages[0]).toContain("https://localhost/verify");
  });

  it("rejects SMTP failures without retaining raw server responses", async () => {
    const { mailbox, sender, operations } = await setup(true);
    const error = await sender.send(message).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toBe("Error: Authentication email delivery failed");
    expect(mailbox.messages).toHaveLength(0);
    const snapshot = operations.timedSnapshot();
    expect(snapshot.counters.smtpFailures).toBe(1);
    expect(snapshot.gauges.smtpPending).toBe(0);
    expect(JSON.stringify(snapshot)).not.toContain("smtp-secret-canary");
  });

  it.each([24, 8])("measures a 24-message burst with slow SMTP in waves of %i", async (size) => {
    let gate = Promise.withResolvers<void>();
    const { mailbox, sender, operations } = await setup(false, "none", () => gate.promise);
    for (let sent = 0; sent < 24; sent += size) {
      gate = Promise.withResolvers<void>();
      const wave = Promise.all(Array.from({ length: size }, () => sender.send(message)));
      try {
        await vi.waitFor(() => expect(mailbox.messages).toHaveLength(sent + size));
        const snapshot = operations.timedSnapshot();
        expect(snapshot.gauges.smtpPending).toBe(size);
        for (const value of [message.to, message.subject, "test-only"]) {
          expect(JSON.stringify(snapshot)).not.toContain(value);
        }
      } finally {
        gate.resolve();
        await wave;
      }
      expect(operations.timedSnapshot().gauges.smtpPending).toBe(0);
    }
    expect(operations.timedSnapshot().counters.smtpFailures).toBe(0);
    expect(mailbox.messages).toHaveLength(24);
  });

  it("delivers exactly once when the monitoring sink fails", async () => {
    const { mailbox, sender, operations } = await setup();
    vi.spyOn(operations, "smtp").mockImplementation(() => {
      throw new Error("private-sampler-canary");
    });
    await sender.send(message);
    expect(mailbox.messages).toHaveLength(1);
  });

  it("requires STARTTLS when configured and does not downgrade to plaintext", async () => {
    const { mailbox, sender } = await setup(false, "starttls");
    await expect(sender.send(message)).rejects.toThrow("Authentication email delivery failed");
    expect(mailbox.messages).toHaveLength(0);
  });

  it("does not create a hidden test mailbox when delivery is disabled", () => {
    expect(createAuthEmailSender(parseApiEnvironment(base))).toBeUndefined();
  });
});
