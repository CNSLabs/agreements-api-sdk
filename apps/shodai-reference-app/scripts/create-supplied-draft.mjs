#!/usr/bin/env node
// Create a draft in the reference app from an agreement JSON that is not in
// the template catalog.
//
// The catalog is public: its templates are listed and read without a login.
// This command is for an agreement that must not be published that way. The
// agreement and its notification rules are stored for the one draft it
// creates. The named owner then finds the draft in the app and continues as
// with any other: fill it in, add participants, deploy.
//
// It calls the backend's admin route, so it needs the backend's service token.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const USAGE = `Usage:
  SERVICE_AUTH_TOKEN=<token> node scripts/create-supplied-draft.mjs \\
    --backend-url <url> --agreement <file> --owner-email <email> --chain-id <id> \\
    [--notifications <file>] [--display-name <name>] [--owner-wallet <address>] \\
    [--init-values <file>] [--doc-uri <uri>] [--dry-run]

  --backend-url     Base URL of the reference app backend, with its base path if it has one.
                    Also read from SHODAI_REFERENCE_BACKEND_URL.
  --agreement       The agreement JSON. It needs its own metadata.templateId, not a catalog one.
  --notifications   The notification rules for this agreement (a JSON object with a rules array).
  --owner-email     The user who will own the draft. They must have signed in to the app before.
  --owner-wallet    Which of the owner's wallets deploys, when they have more than one.
  --chain-id        The chain the agreement will be deployed on.
  --init-values     A JSON object of variable values to start the draft with.
  --dry-run         Read the files and print what would be sent. Sends nothing and needs no token.

The service token is read from SERVICE_AUTH_TOKEN, never from an argument.`;

const VALUE_OPTIONS = new Map([
  ['--backend-url', 'backendUrl'],
  ['--agreement', 'agreement'],
  ['--notifications', 'notifications'],
  ['--owner-email', 'ownerEmail'],
  ['--owner-wallet', 'ownerWallet'],
  ['--chain-id', 'chainId'],
  ['--display-name', 'displayName'],
  ['--init-values', 'initValues'],
  ['--doc-uri', 'docUri'],
]);

export function parseArgs(args) {
  const parsed = { dryRun: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') continue;
    if (arg === '--dry-run') {
      parsed.dryRun = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
      continue;
    }
    const key = VALUE_OPTIONS.get(arg);
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
    parsed[key] = value;
    index += 1;
  }
  return parsed;
}

/** The admin route under the backend's base URL. The token is refused over plain HTTP, except to this machine. */
export function suppliedDraftsUrl(backendUrl) {
  let url;
  try {
    url = new URL(backendUrl);
  } catch {
    throw new Error(`--backend-url is not a URL: ${backendUrl}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('--backend-url must use https: the service token is sent with the request');
  }
  const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return new URL(`${basePath}agreements-api/agreements/admin/supplied-drafts`, url.origin).toString();
}

export async function buildRequestBody(options) {
  const missing = [
    ['--agreement', options.agreement],
    ['--owner-email', options.ownerEmail],
    ['--chain-id', options.chainId],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) throw new Error(`Missing ${missing.join(', ')}`);

  const chainId = Number(options.chainId);
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error('--chain-id must be a positive whole number');

  const agreement = await readJsonObject(options.agreement, '--agreement');
  return {
    ownerEmail: options.ownerEmail,
    ...(options.ownerWallet ? { ownerWalletAddress: options.ownerWallet } : {}),
    chainId,
    ...(options.displayName ? { displayName: options.displayName } : {}),
    agreement,
    ...(options.notifications ? { notificationTemplate: await readJsonObject(options.notifications, '--notifications') } : {}),
    ...(options.initValues ? { initValues: await readJsonObject(options.initValues, '--init-values') } : {}),
    ...(options.docUri ? { docUri: options.docUri } : {}),
  };
}

async function readJsonObject(file, option) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`${option}: cannot read ${file} as JSON (${error.message})`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${option}: ${file} must hold a JSON object`);
  }
  return parsed;
}

function summarize(body, url) {
  return {
    url,
    ownerEmail: body.ownerEmail,
    ...(body.ownerWalletAddress ? { ownerWalletAddress: body.ownerWalletAddress } : {}),
    chainId: body.chainId,
    displayName: body.displayName ?? '',
    templateId: body.agreement?.metadata?.templateId ?? body.agreement?.metadata?.id ?? null,
    notificationRuleCount: Array.isArray(body.notificationTemplate?.rules) ? body.notificationTemplate.rules.length : 0,
    initValueKeys: Object.keys(body.initValues ?? {}),
  };
}

export async function main(args, env = process.env, out = console) {
  const options = parseArgs(args);
  if (options.help) {
    out.log(USAGE);
    return 0;
  }

  const backendUrl = options.backendUrl || env.SHODAI_REFERENCE_BACKEND_URL;
  if (!backendUrl) throw new Error('Missing --backend-url (or SHODAI_REFERENCE_BACKEND_URL)');
  const url = suppliedDraftsUrl(backendUrl);
  const body = await buildRequestBody(options);

  if (options.dryRun) {
    out.log(JSON.stringify({ dryRun: true, wouldSend: summarize(body, url) }, null, 2));
    return 0;
  }

  const token = env.SERVICE_AUTH_TOKEN;
  if (!token) throw new Error('SERVICE_AUTH_TOKEN is required');

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-service-token': token },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let result;
  try {
    result = text ? JSON.parse(text) : null;
  } catch {
    result = text;
  }
  if (!response.ok) {
    const message = typeof result === 'object' && result !== null && 'message' in result ? result.message : result;
    out.error(`The backend refused the draft (${response.status}): ${Array.isArray(message) ? message.join('; ') : message}`);
    return 1;
  }
  out.log(JSON.stringify(result, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      console.error(`\n${USAGE}`);
      process.exit(2);
    },
  );
}
