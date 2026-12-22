const getFolder = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");

/** Finds the `.csproj` of the nearest folder that holds one; `undefined` for a file outside every project. */
export function createProjectFinder(paths: readonly string[]): (path: string) => string | undefined {
  const projects = new Map(
    paths.filter((path) => path.toLowerCase().endsWith(".csproj")).map((path) => [getFolder(path), path]),
  );
  const folders = [...projects.keys()].sort((a, b) => b.length - a.length);
  return (path) => {
    const folder = folders.find((candidate) => candidate === "." || path.startsWith(`${candidate}/`));
    return folder === undefined ? undefined : projects.get(folder);
  };
}
