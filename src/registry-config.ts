import { join } from "node:path";
import { homedir } from "node:os";

export interface RegistryDef {
  url: string;
  token?: string;
}

export interface RegistryConfig {
  defaultRegistry?: RegistryDef;
  scopes: Map<string, RegistryDef>;
  tokens: Map<string, string>;
}

const NPM_REGISTRY = "https://registry.npmjs.org";

function trimUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function expandEnv(s: string): string {
  return s.replace(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => {
    const name = a ?? b;
    return process.env[name] ?? "";
  });
}

function parseInlineTable(s: string): Record<string, string> {
  const inner = s.trim().replace(/^\{/, "").replace(/\}$/, "");
  const out: Record<string, string> = {};
  for (const part of inner.split(",")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    out[part.slice(0, eq).trim()] = unquote(part.slice(eq + 1));
  }
  return out;
}

function parseRegistryValue(raw: string): RegistryDef | null {
  const v = raw.trim();
  if (v.startsWith("{")) {
    const table = parseInlineTable(v);
    if (!table.url) return null;
    return { url: trimUrl(expandEnv(table.url)), token: table.token ? expandEnv(table.token) : undefined };
  }
  if (v.startsWith('"') || v.startsWith("'")) {
    return { url: trimUrl(expandEnv(unquote(v))) };
  }
  return null;
}

export function parseBunfig(text: string): Pick<RegistryConfig, "defaultRegistry" | "scopes"> {
  const scopes = new Map<string, RegistryDef>();
  let defaultRegistry: RegistryDef | undefined;
  let section = "";

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = header[1]!.trim();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = unquote(line.slice(0, eq));
    const value = line.slice(eq + 1);

    if (section === "install" && key === "registry") {
      defaultRegistry = parseRegistryValue(value) ?? undefined;
    } else if (section === "install.scopes") {
      const def = parseRegistryValue(value);
      if (def) scopes.set(key, def);
    }
  }
  return { defaultRegistry, scopes };
}

export function parseNpmrc(text: string): RegistryConfig {
  const config: RegistryConfig = { scopes: new Map(), tokens: new Map() };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = expandEnv(line.slice(eq + 1).trim());

    if (key === "registry") {
      config.defaultRegistry = { url: trimUrl(value) };
    } else if (key.startsWith("@") && key.endsWith(":registry")) {
      config.scopes.set(key.slice(0, -":registry".length), { url: trimUrl(value) });
    } else {
      const token = /^\/\/([^/]+)\/:_authToken$/.exec(key);
      if (token) config.tokens.set(token[1]!, value);
    }
  }
  return config;
}

async function readIfExists(path: string): Promise<string | null> {
  const file = Bun.file(path);
  return (await file.exists()) ? file.text() : null;
}

function merge(base: RegistryConfig, override: RegistryConfig): RegistryConfig {
  return {
    defaultRegistry: override.defaultRegistry ?? base.defaultRegistry,
    scopes: new Map([...base.scopes, ...override.scopes]),
    tokens: new Map([...base.tokens, ...override.tokens]),
  };
}

export async function loadRegistryConfig(rootDir: string, home: string = homedir()): Promise<RegistryConfig> {
  let config: RegistryConfig = { scopes: new Map(), tokens: new Map() };

  const globalBunfig = await readIfExists(join(home, ".bunfig.toml"));
  if (globalBunfig) {
    const parsed = parseBunfig(globalBunfig);
    config = merge(config, { ...parsed, tokens: new Map() });
  }

  const userNpmrc = await readIfExists(join(home, ".npmrc"));
  if (userNpmrc) config = merge(config, parseNpmrc(userNpmrc));

  const projectNpmrc = await readIfExists(join(rootDir, ".npmrc"));
  if (projectNpmrc) config = merge(config, parseNpmrc(projectNpmrc));

  const bunfig = await readIfExists(join(rootDir, "bunfig.toml"));
  if (bunfig) {
    const parsed = parseBunfig(bunfig);
    config = merge(config, { ...parsed, tokens: new Map() });
  }

  return config;
}

export function resolveRegistry(
  name: string,
  config: RegistryConfig,
): { url: string; token?: string } {
  let def: RegistryDef | undefined;
  if (name.startsWith("@")) {
    const scope = name.split("/")[0]!;
    def = config.scopes.get(scope) ?? config.scopes.get(scope.slice(1));
  }
  def ??= config.defaultRegistry ?? { url: NPM_REGISTRY };

  let token = def.token;
  if (!token) {
    try {
      token = config.tokens.get(new URL(def.url).host);
    } catch {
      token = undefined;
    }
  }
  return token ? { url: def.url, token } : { url: def.url };
}
