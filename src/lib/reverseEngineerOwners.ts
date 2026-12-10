/**
 * Display mirror of GTIH codebase owner pool.
 * Server `codebaseOwnerRoster.js` remains authoritative for Job profile text.
 * `profile` = short checkbox blurb under the name; `fullProfile` = tooltip body
 * (role title omitted — already shown as `profile`; Title / output_spec guidance
 * stays server-side for Hanuman only).
 */

export type ReverseEngineerOwnerOption = {
  id: string;
  owner: string;
  profile: string;
  fullProfile: string;
};

export const REVERSE_ENGINEER_OWNER_POOL: readonly ReverseEngineerOwnerOption[] =
  Object.freeze([
    Object.freeze({
      id: "thor",
      owner: "Thor",
      profile: "code designer & developer",
      fullProfile:
        "Owns how the program is built and delivered as working behavior.",
    }),
    Object.freeze({
      id: "hulk",
      owner: "Hulk",
      profile: "security vulnerabilities",
      fullProfile:
        "Owns trust boundaries, abuse cases, and protection of people and data.",
    }),
    Object.freeze({
      id: "robin",
      owner: "Robin",
      profile: "UX/UI",
      fullProfile: "Owns what people see, feel, and accomplish.",
    }),
    Object.freeze({
      id: "moshe",
      owner: "Moshe",
      profile: "product management & strategy",
      fullProfile:
        "Owns the why — who the product is for, which need it fulfills, and what “success” means as a fulfilled user/business outcome.",
    }),
    Object.freeze({
      id: "hezi",
      owner: "Hezi",
      profile: "system architecture & data engineering",
      fullProfile:
        "Owns the macro shape — how major capabilities connect, how information moves end-to-end, and how the whole stays coherent under load.",
    }),
    Object.freeze({
      id: "elisha",
      owner: "Elisha",
      profile: "QA & DevOps",
      fullProfile:
        "Owns correctness under stress and operability — what must hold before people rely on it, how failures surface, and how the service stays reliable.",
    }),
  ]);
