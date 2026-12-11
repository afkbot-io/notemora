import { projectRoleLabels, projectRoleOptions } from "./api";
import type { ProjectRole } from "./api";

export function RoleSelect({
  name = "role",
  label = "Роль в проекте",
  role = "member",
  group = false,
}: {
  name?: string;
  label?: string;
  role?: ProjectRole;
  group?: boolean;
}) {
  const options = group ? (["guest", "member"] as const) : projectRoleOptions;
  return (
    <label>
      {label}
      <select name={name} defaultValue={role === "moderator" ? "member" : role}>
        {options.map((option) => (
          <option value={option} key={option}>
            {projectRoleLabels[option]}
          </option>
        ))}
      </select>
    </label>
  );
}
