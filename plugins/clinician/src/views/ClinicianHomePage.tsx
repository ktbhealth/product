import { Link } from "@tanstack/react-router";
import { ClipboardListIcon, UsersIcon } from "lucide-react";

import { sliceMessages } from "@physal/framework/i18n";
import type { PageContext } from "@physal/framework/kernel";
import { transcriptionBackend, transcriptionDriverId } from "@ktb/consultations/backend";
import { WhisperWarmupCard } from "@ktb/consultations/views";

import { clinicianMessages, I18N_NAMESPACE } from "../i18n.ts";
import { usePortalInstanceId } from "./portal-base.ts";

/** Clinical portal landing: the instance index — a directory of
 * the portal's sections. Section pages are the domain plugins' views
 * mounted as portal pages; in-page links that target app routes
 * (/patients/$id, /consultations/new, …) still navigate to the app
 * shell until those surfaces get portal twins. The shared workspace
 * mounts under /portal/doctor and /portal/secretary — links resolve the
 * current instance from the live pathname. */
export function ClinicianHomePage({ ctx }: { data: unknown; ctx: PageContext }) {
	const t = sliceMessages(ctx.i18n, I18N_NAMESPACE, clinicianMessages(ctx.locale)).home;
	const instance = usePortalInstanceId();
	return (
		<div className="mx-auto max-w-3xl p-6">
			<h1 className="text-2xl font-bold tracking-tight">{t.title}</h1>
			<p className="mt-1 text-sm text-muted-foreground">{t.subtitle}</p>
			{/* One-time speech-model warm-up (doctor portal only): downloads
			 * the Whisper weights in the background so the first
			 * consultation doesn't pay the ~50 MB fetch. Fire-and-forget —
			 * never blocks the workspace; dismiss persists per device. */}
			{instance === "doctor" ? (
				<div className="mt-6">
					<WhisperWarmupCard
						backend={transcriptionBackend}
						driverId={transcriptionDriverId}
						i18n={ctx.i18n}
						locale={ctx.locale}
					/>
				</div>
			) : null}
			<div className="mt-6 grid gap-4 sm:grid-cols-2">
				<Link
					to="/portal/$instance/$"
					params={{ instance, _splat: "patients" }}
					className="flex items-center gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm transition hover:border-foreground/20 hover:shadow"
				>
					<span className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
						<UsersIcon className="size-5" />
					</span>
					<span>
						<span className="block font-semibold">{t.patientsTitle}</span>
						<span className="block text-sm text-muted-foreground">{t.patientsDesc}</span>
					</span>
				</Link>
				<Link
					to="/portal/$instance/$"
					params={{ instance, _splat: "consultations" }}
					className="flex items-center gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm transition hover:border-foreground/20 hover:shadow"
				>
					<span className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
						<ClipboardListIcon className="size-5" />
					</span>
					<span>
						<span className="block font-semibold">{t.consultationsTitle}</span>
						<span className="block text-sm text-muted-foreground">{t.consultationsDesc}</span>
					</span>
				</Link>
			</div>
		</div>
	);
}
