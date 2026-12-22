import * as path from "path";
import { config } from "../../config/env";

export function deployRoot(): string {
  return path.resolve(config.deployRoot);
}

/** What names an instance's Docker resources: its Compose project name, stored when the instance is created and never derived again. */
export type InstanceNaming = { composeName: string } | { compose_name: string };

/** What names an instance's checkout on disk. Stored apart from the Compose name, and just as fixed. */
export type InstanceFolderNaming = ({ deployFolder: string } | { deploy_folder: string });

export function expectedComposeProjectName(instance: InstanceNaming): string {
  return "composeName" in instance ? instance.composeName : instance.compose_name;
}

export function projectFolderName(instance: InstanceFolderNaming): string {
  return "deployFolder" in instance ? instance.deployFolder : instance.deploy_folder;
}

export function projectRepoDir(instance: InstanceFolderNaming): string {
  return path.join(deployRoot(), projectFolderName(instance));
}

export function slugify(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "project";
}

/** The folder and Compose name of a new instance. Built from its immutable ID, so a rename of the project or instance never moves it
 *  and two instances can never collide. */
export function newInstanceNaming(instanceId: number, projectName: string): { composeName: string; deployFolder: string } {
  const name = `${instanceId}-${slugify(projectName)}`;
  return { composeName: name, deployFolder: name };
}
