import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { CliError } from '../errors.js';
import { SKILL_GUIDE, SKILL_MARKER, SKILL_STUB } from '../skill-guide.js';

const SKILL_FOLDER_NAME = 'bb';
const SKILL_FILE_NAME = 'SKILL.md';

const defaultSkillsDirectory = () => join(homedir(), '.claude', 'skills');

const skillFilePath = (skillsDirectory: string) => join(skillsDirectory, SKILL_FOLDER_NAME, SKILL_FILE_NAME);

const readInstalledSkill = (skillsDirectory: string) => readFile(skillFilePath(skillsDirectory), 'utf8').catch(() => undefined);

const requireOwnSkill = (installedSkill: string, skillsDirectory: string) => {
  if (installedSkill.includes(SKILL_MARKER)) return;
  throw new CliError(`${skillFilePath(skillsDirectory)} was not installed by "bb skill setup". Move or remove it first.`);
};

const setupSkill = async (options: { dir?: string }) => {
  const skillsDirectory = options.dir ?? defaultSkillsDirectory();
  const installedSkill = await readInstalledSkill(skillsDirectory);
  if (installedSkill !== undefined) requireOwnSkill(installedSkill, skillsDirectory);
  await mkdir(join(skillsDirectory, SKILL_FOLDER_NAME), { recursive: true });
  await writeFile(skillFilePath(skillsDirectory), SKILL_STUB);
  console.log(`Installed the bb skill at ${skillFilePath(skillsDirectory)}.`);
};

const removeSkill = async (options: { dir?: string }) => {
  const skillsDirectory = options.dir ?? defaultSkillsDirectory();
  const installedSkill = await readInstalledSkill(skillsDirectory);
  if (installedSkill === undefined) {
    console.log('The bb skill is not installed.');
    return;
  }
  requireOwnSkill(installedSkill, skillsDirectory);
  await rm(join(skillsDirectory, SKILL_FOLDER_NAME), { recursive: true });
  console.log(`Removed the bb skill from ${skillsDirectory}.`);
};

export const registerSkill = (program: Command) => {
  const skill = program.command('skill').description('Teach an AI agent how to use bb');

  skill.command('show')
    .description('Print the guide that the bb skill gives agents')
    .action(() => console.log(SKILL_GUIDE));

  skill.command('setup')
    .description('Install the bb skill for Claude Code')
    .option('--dir <directory>', 'skills directory (default: ~/.claude/skills)')
    .action(setupSkill);

  skill.command('remove')
    .description('Remove the bb skill')
    .option('--dir <directory>', 'skills directory (default: ~/.claude/skills)')
    .action(removeSkill);
};
