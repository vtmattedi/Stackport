import * as path from "path";
import { config } from "../../config/env";
import type { Project } from "./types";

export function deployRoot(): string {
  return path.resolve(config.deployRoot);
}

/** What names a project on disk and in Docker: its id and, once stored, a slug that a rename leaves alone. A row not yet given one derives it from the name. */
export type ProjectNaming = Pick<Project, "id" | "name"> & ({ composeSlug: string | null | undefined } | { compose_slug: string | null | undefined });

/** What also names the checkout on disk. The folder is stored apart from the Compose name; a row not yet given one uses the Compose name. */
export type ProjectFolderNaming = ProjectNaming & ({ deployFolder: string | null | undefined } | { deploy_folder: string | null | undefined });

export function projectFolderName(project: ProjectFolderNaming): string {
  return ("deployFolder" in project ? project.deployFolder : project.deploy_folder) || expectedComposeProjectName(project);
}

export function projectRepoDir(project: ProjectFolderNaming): string {
  return path.join(deployRoot(), projectFolderName(project));
}

export function slugify(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "project";
}

export function expectedComposeProjectName(project: ProjectNaming): string {
  return `${project.id}-${("composeSlug" in project ? project.composeSlug : project.compose_slug) || slugify(project.name)}`;
}
