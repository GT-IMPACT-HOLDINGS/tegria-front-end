import { DEPLOY_TARGET } from "../deployTarget";
import packageJson from "../../package.json";

/** Fields shown in About Tegria. Empty strings are values not stamped yet. */
export interface BuildIdentity {
  version: string;
  buildId: string;
  buildNumber: string;
  branch: string;
  buildTime: string;
  environment: string;
}

function present(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Identity of the running frontend. Git and CI stamps can fill the blanks later. */
export function getBuildIdentity(): BuildIdentity {
  return {
    version: present(packageJson.version),
    buildId: "",
    buildNumber: "",
    branch: "",
    buildTime: present(
      typeof __TEGRIA_DEPLOYED_AT__ === "string" ? __TEGRIA_DEPLOYED_AT__ : ""
    ),
    environment: present(DEPLOY_TARGET),
  };
}

/** Plain-text block for Copy details, including fields that are still empty. */
export function formatBuildIdentity(
  identity: BuildIdentity = getBuildIdentity()
): string {
  return [
    `Version: ${identity.version}`,
    `Build ID: ${identity.buildId}`,
    `Build number: ${identity.buildNumber}`,
    `Branch: ${identity.branch}`,
    `Build time: ${identity.buildTime}`,
    `Environment: ${identity.environment}`,
  ].join("\n");
}
