import type { PanelPageContext } from "@physal/framework/kernel";
import type { AdminPatientRow, OwnerOption } from "./index.ts";
import { AdminPatientsPage } from "./views/AdminPatientsPage.tsx";

interface AdminPatientsData {
	patients: AdminPatientRow[];
	owners: OwnerOption[];
}

/**
 * `panel.pages` component for /platform/patients: the host
 * dispatcher hands the loader Effect's result as `data`; this wrapper
 * narrows it back into the view's props so the page contract stays a
 * single `{ data }` (the admin gate already ran in the layout's
 * beforeLoad and inside `Patients.adminList`). `ctx.locale` feeds the
 * view's catalog.
 */
export function PatientsPlatformPage({ data, ctx }: { data: unknown; ctx: PanelPageContext }) {
	const { patients, owners } = data as AdminPatientsData;
	return (
		<AdminPatientsPage patients={patients} owners={owners} i18n={ctx.i18n} locale={ctx.locale} />
	);
}
