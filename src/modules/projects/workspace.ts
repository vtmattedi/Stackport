import * as path from "path";
import { config } from "../../config/env";
import type { Project } from "./types";

export function deployRoot(): string {
  return path.resolve(config.deployRoot);
}

/** What names a project on disk and in Docker: its id and, once stored, a slug that a rename leaves alone. A row not yet given one derives it from the name. */
export type ProjectNaming = Pick<Project, "id" | "name"> & { composeSlug?: string | null; compose_slug?: string | null };

export function projectRepoDir(project: ProjectNaming): string {
  return path.join(deployRoot(), expectedComposeProjectName(project));
}

export function slugify(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "project";
}

export function expectedComposeProjectName(project: ProjectNaming): string {
  return `${project.id}-${project.composeSlug || project.compose_slug || slugify(project.name)}`;
}
