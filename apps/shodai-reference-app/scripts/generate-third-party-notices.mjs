import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const outputFile = 'THIRD_PARTY_NOTICES.md';
const reviewLicensePatterns = [
  /^Unknown$/i,
  /^LGPL/i,
  /^MPL/i,
  /^FSL/i,
  /^CC-BY/i,
  /^Python-2\.0$/i,
  /^BSD$/i,
];

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});

async function main() {
  const checkOnly = process.argv.includes('--check');
  const inventory = await loadLicenseInventory();
  const markdown = renderNotices(inventory);

  if (checkOnly) {
    const existing = await fs.readFile(outputFile, 'utf8').catch(() => '');
    if (existing !== markdown) {
      throw new Error(`${outputFile} is out of date. Run pnpm notices:generate.`);
    }
    console.log(`${outputFile} is up to date.`);
    return;
  }

  await fs.writeFile(outputFile, markdown);
  console.log(`Wrote ${outputFile}.`);
}

async function loadLicenseInventory() {
  const { stdout } = await execFileAsync('pnpm', ['licenses', 'list', '--json'], {
    maxBuffer: 1024 * 1024 * 64,
  });
  const grouped = JSON.parse(stdout);
  const platformPackages = await loadPlatformPackages();
  const entries = [];
  const families = new Map();

  for (const [license, packages] of Object.entries(grouped)) {
    for (const item of packages) {
      const platformPackage = platformPackages.get(item.name);
      if (platformPackage) {
        // pnpm installs, and so reports, only the build for this machine.
        // Listing it by name would make this file differ between machines.
        if (!platformPackage.family) continue;
        const key = `${platformPackage.family}\n${license}`;
        if (families.has(key)) continue;
        families.set(key, true);
        entries.push({
          name: platformPackage.family,
          versions: platformPackage.familyVersions,
          license,
          homepage: item.homepage || item.repository?.url || '',
          description: item.description || '',
        });
        continue;
      }
      entries.push({
        name: item.name,
        versions: [...new Set(item.versions || [])].sort(compareVersions),
        license,
        homepage: item.homepage || item.repository?.url || '',
        description: item.description || '',
      });
    }
  }

  entries.sort((a, b) => a.name.localeCompare(b.name) || a.license.localeCompare(b.license));
  return entries;
}

/**
 * The packages the lockfile limits to an operating system or a processor,
 * read from the lockfile so that the answer is the same on every machine.
 *
 * Such a package is one build of several (`@esbuild/darwin-arm64`,
 * `@esbuild/linux-x64`, ...). Its family is the name with the platform part
 * replaced by `*`, and the family's versions are those of all its builds. A
 * package with no platform part in its name has no builds for other
 * platforms (`fsevents`, macOS only) and gets no family.
 */
async function loadPlatformPackages() {
  const lockfile = await fs.readFile(await findLockfile(), 'utf8');
  const lines = lockfile.split('\n');
  const start = lines.indexOf('packages:');
  const packages = new Map();
  if (start === -1) return packages;

  let current = null;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\S/.test(line)) break;
    const header = line.match(/^ {2}'?([^\s'][^']*?)'?:$/);
    if (header) {
      const separator = header[1].lastIndexOf('@');
      current = { name: header[1].slice(0, separator), version: header[1].slice(separator + 1), platforms: [] };
      continue;
    }
    const limit = line.match(/^ {4}(?:os|cpu|libc): \[(.*)\]$/);
    if (limit && current) {
      if (current.platforms.length === 0) {
        const versions = packages.get(current.name)?.versions || [];
        packages.set(current.name, { versions: [...versions, current.version], platforms: current.platforms });
      }
      current.platforms.push(...limit[1].split(',').map((value) => value.trim()).filter(Boolean));
    }
  }

  const familyVersions = new Map();
  for (const [name, entry] of packages) {
    entry.family = platformFamily(name, entry.platforms);
    if (!entry.family) continue;
    familyVersions.set(entry.family, [...(familyVersions.get(entry.family) || []), ...entry.versions]);
  }
  for (const entry of packages.values()) {
    entry.familyVersions = entry.family
      ? [...new Set(familyVersions.get(entry.family))].sort(compareVersions)
      : [];
  }
  return packages;
}

function platformFamily(name, platforms) {
  // `linuxmusl` is how some packages spell Linux with musl in their names.
  const tokens = [...new Set([...platforms, 'linuxmusl'])].map((token) => token.replace(/[^a-z0-9]/gi, ''));
  let cut = -1;
  for (const token of tokens) {
    if (!token) continue;
    const match = name.match(new RegExp(`[-/]${token}(?=-|$)`));
    if (match && (cut === -1 || match.index < cut)) cut = match.index;
  }
  return cut === -1 ? null : `${name.slice(0, cut + 1)}*`;
}

async function findLockfile() {
  let dir = process.cwd();
  for (;;) {
    const candidate = path.join(dir, 'pnpm-lock.yaml');
    if (await fs.access(candidate).then(() => true, () => false)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('pnpm-lock.yaml was not found above the reference app');
    dir = parent;
  }
}

function renderNotices(entries) {
  const summary = summarizeByLicense(entries);
  const reviewEntries = entries.filter((entry) => requiresReview(entry.license));

  const lines = [
    '# Third-Party Notices',
    '',
    'Generated from the pnpm lockfile with `pnpm licenses list --json`.',
    '',
    'This file is a dependency license inventory for release review. It is not a substitute for legal review, and it does not replace license texts that individual dependencies may require in distributed artifacts.',
    '',
    'A package that the lockfile limits to an operating system or a processor is one build of several, and only the build for the generating machine is installed. Such packages are listed once per family, as `@esbuild/*`, with the versions of all the builds and the license of the installed one, so that this file is the same on every machine. A platform-limited package without builds for other platforms, such as `fsevents`, is left out.',
    '',
    'Regenerate it after dependency changes:',
    '',
    '```sh',
    'pnpm --filter shodai-reference-app notices:generate',
    'pnpm --filter shodai-reference-app notices:check',
    '```',
    '',
    '## License Summary',
    '',
    '| License | Packages |',
    '| --- | ---: |',
    ...summary.map(([license, count]) => `| ${cell(license)} | ${count} |`),
    '',
    '## Licenses Requiring Human Review',
    '',
  ];

  if (reviewEntries.length === 0) {
    lines.push('No dependency license categories matched the review list.');
  } else {
    lines.push('| Package | Versions | License | Homepage |');
    lines.push('| --- | --- | --- | --- |');
    for (const entry of reviewEntries) {
      lines.push(renderEntryRow(entry));
    }
  }

  lines.push(
    '',
    '## Dependency Inventory',
    '',
    '| Package | Versions | License | Homepage |',
    '| --- | --- | --- | --- |',
  );

  for (const entry of entries) {
    lines.push(renderEntryRow(entry));
  }

  lines.push('');
  return `${lines.join('\n')}`;
}

function summarizeByLicense(entries) {
  const counts = new Map();
  for (const entry of entries) counts.set(entry.license, (counts.get(entry.license) || 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function renderEntryRow(entry) {
  const homepage = entry.homepage ? `[link](${entry.homepage})` : '';
  return `| ${cell(entry.name)} | ${cell(entry.versions.join(', '))} | ${cell(entry.license)} | ${homepage} |`;
}

function requiresReview(license) {
  return reviewLicensePatterns.some((pattern) => pattern.test(license));
}

function cell(value) {
  return String(value || '')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ')
    .trim();
}

function compareVersions(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}
