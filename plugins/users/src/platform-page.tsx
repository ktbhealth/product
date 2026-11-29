import type { PanelPageContext } from "@physal/framework/kernel";
import type { AdminUserRow } from "./index.ts";
import { AdminUsersPage } from "./views/AdminUsersPage.tsx";

/**
 * `panel.pages` component for /platform/users: the host
 * dispatcher hands the loader Effect's result as `data`; this wrapper
 * narrows it back into the view's props (the admin gate already ran in
 * the layout's beforeLoad and inside `Users.adminList`). `ctx.locale`
 * feeds the view's catalog.
 */
export function UsersPlatformPage({ data, ctx }: { data: unknown; ctx: PanelPageContext }) {
	const users = data as AdminUserRow[];
	return <AdminUsersPage users={users} i18n={ctx.i18n} locale={ctx.locale} />;
}
