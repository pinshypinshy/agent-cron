import type { LaunchdCalendar } from "./schedule.js";

type PlistValue = string | number | boolean | readonly PlistValue[] | { readonly [key: string]: PlistValue };

function escapeXml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function render(value: PlistValue, indent: string): string {
  const next = indent + "  ";
  if (typeof value === "string") return `${indent}<string>${escapeXml(value)}</string>`;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error(`plist の数値は整数だけ: ${value}`);
    return `${indent}<integer>${value}</integer>`;
  }
  if (typeof value === "boolean") return `${indent}<${value}/>`;
  if (Array.isArray(value)) {
    return [`${indent}<array>`, ...value.map((v: PlistValue) => render(v, next)), `${indent}</array>`].join("\n");
  }
  const entries = Object.entries(value as { readonly [key: string]: PlistValue });
  return [
    `${indent}<dict>`,
    ...entries.flatMap(([k, v]) => [`${next}<key>${escapeXml(k)}</key>`, render(v, next)]),
    `${indent}</dict>`,
  ].join("\n");
}

export interface JobPlistInput {
  readonly label: string;
  readonly programArguments: readonly string[];
  readonly calendars: readonly LaunchdCalendar[];
  readonly workingDirectory: string;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly pathEnv: string;
}

export function renderJobPlist(input: JobPlistInput): string {
  const calendars = input.calendars.map((c) => ({ ...c }) as { [key: string]: number });
  const dict: { [key: string]: PlistValue } = {
    Label: input.label,
    ProgramArguments: input.programArguments,
    StartCalendarInterval: calendars.length === 1 ? calendars[0]! : calendars,
    // launchd のジョブは ~/.zshenv を読まないので PATH を渡す
    EnvironmentVariables: { PATH: input.pathEnv },
    WorkingDirectory: input.workingDirectory,
    StandardOutPath: input.stdoutPath,
    StandardErrorPath: input.stderrPath,
    RunAtLoad: false,
    // 指定しないと CPU と I/O が軽く絞られる（launchd.plist(5)）。時刻に間に合わせたい作業なので絞らせない
    ProcessType: "Interactive",
  };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    render(dict, ""),
    "</plist>",
    "",
  ].join("\n");
}
