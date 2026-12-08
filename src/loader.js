import fs from 'fs-extra';
import path from 'path';

/**
 * Load a panel member's definition from its directory.
 *
 * SOUL.md defines identity and voice; RULES.md defines hard constraints.
 * Both are required — a missing file is a configuration error, not a warning.
 */
export async function loadAgent(dir) {
  const [soul, rules] = await Promise.all([
    readRequired(path.join(dir, 'SOUL.md')),
    readRequired(path.join(dir, 'RULES.md')),
  ]);
  return { dir, soul, rules };
}

async function readRequired(file) {
  if (!(await fs.pathExists(file))) {
    throw new Error(`Missing agent definition: ${file}`);
  }
  return fs.readFile(file, 'utf8');
}
