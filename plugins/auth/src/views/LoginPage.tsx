import { Link } from "@tanstack/react-router";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { authClient } from "@physal/framework/auth-better/client";
import { doctorContextFn, ensureDoctorProfileFn } from "@ktb/doctors/fns";
import { sliceMessages } from "@physal/framework/i18n";
import type { PageI18nSlice } from "@physal/framework/kernel";

import { Alert, AlertDescription } from "@physal/framework/ui/components/alert";
import { Button } from "@physal/framework/ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@physal/framework/ui/components/card";
import { Input } from "@physal/framework/ui/components/input";
import { Label } from "@physal/framework/ui/components/label";
import { Spinner } from "@physal/framework/ui/components/spinner";
import { Tabs, TabsList, TabsTrigger } from "@physal/framework/ui/components/tabs";
import { Turnstile } from "@physal/framework/ui/components/turnstile";

import { authMessages, I18N_NAMESPACE } from "@physal/framework/auth-plugin/i18n";
import { ForgotPasswordLink } from "@physal/framework/auth-plugin/views";

/**
 * Sign-in / create-account page. `locale` arrives via the route loader (localeFn) — plugins
 * cannot import the host's Paraglide runtime. `emailEnabled` tells the
 * sign-up flow whether a verification message can actually be sent.
 * The better-auth client is inherently impl-bound (documented
 * vite.config exception).
 */
export function LoginPage({
	i18n,

	locale,
	emailEnabled,
	secretaryLoginEnabled,
}: {
	/** DB catalog slice for this route's namespaces. */
	i18n?: PageI18nSlice;
	readonly locale: string;
	readonly emailEnabled: boolean;
	/** Whether /login/secretary's whole flow is live — the
	 * /login picker's rule, resolved by the route loader. */
	readonly secretaryLoginEnabled: boolean;
}) {
	const t = sliceMessages(i18n, I18N_NAMESPACE, authMessages(locale));
	const [mode, setMode] = useState<"in" | "up">("in");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [confirmPassword, setConfirmPassword] = useState("");
	const [showPassword, setShowPassword] = useState(false);
	const [captchaToken, setCaptchaToken] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		if (!email.trim() || !password || pending) return;
		if (mode === "up" && confirmPassword !== password) {
			setError(t.errorPasswordMismatch);
			return;
		}
		setPending(true);
		setError(null);
		const credentials = {
			email,
			password,
			captchaToken: captchaToken ?? undefined,
		};
		/* v8 ignore next -- split() always yields a first element */
		const signUpName = email.split("@")[0] ?? email;
		const res =
			mode === "up"
				? await authClient.signUp.email({
						...credentials,
						name: signUpName,
						// Where the emailed verification link lands.
						callbackURL: "/verify-email",
					} as Parameters<typeof authClient.signUp.email>[0])
				: await authClient.signIn.email(
						credentials as Parameters<typeof authClient.signIn.email>[0],
					);
		if (res.error) {
			setPending(false);
			setError(res.error.message ?? t.errorFallback);
			return;
		}
		// Signed in: stay pending until the browser navigates away.
		if (mode === "up") {
			// This is the doctor sign-up: the new account gets its own doctor
			// profile, then goes through the verification step — but only
			// when this deployment can actually send the email.
			await ensureDoctorProfileFn();
			window.location.assign(emailEnabled ? "/verify-email" : "/portal/doctor");
			return;
		}
		// Straight into the clinical portal the account belongs to —
		// owners land on the doctor instance, delegated-only accounts on
		// the secretary one (the rule /doctors/select applies). An
		// account with no doctor profile is a patient account: it only
		// has the patient portal.
		const context = await doctorContextFn();
		if (context === null) {
			window.location.assign("/doctors/select");
			return;
		}
		const profiles = context.profiles;
		window.location.assign(
			profiles.length === 0
				? "/portal/patient"
				: profiles.some((p) => p.role === "owner")
					? "/portal/doctor"
					: "/portal/secretary",
		);
	};

	return (
		<div className="flex min-h-[60vh] items-center justify-center">
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle>{mode === "in" ? t.headingIn : t.headingUp}</CardTitle>
					<CardDescription>{mode === "in" ? t.descIn : t.descUp}</CardDescription>
				</CardHeader>
				<CardContent>
					<Tabs
						value={mode}
						onValueChange={(value) => {
							setMode(value as "in" | "up");
							setConfirmPassword("");
							setError(null);
						}}
						className="mb-4"
					>
						<TabsList className="w-full">
							<TabsTrigger value="in">{t.tabIn}</TabsTrigger>
							<TabsTrigger value="up">{t.tabUp}</TabsTrigger>
						</TabsList>
					</Tabs>
					<form onSubmit={submit} className="flex flex-col gap-4">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="email">{t.email}</Label>
							<Input
								id="email"
								type="email"
								autoComplete="email"
								required
								value={email}
								onChange={(e) => setEmail(e.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<div className="flex items-center justify-between">
								<Label htmlFor="password">{t.password}</Label>
								{mode === "in" ? <ForgotPasswordLink>{t.forgotLink}</ForgotPasswordLink> : null}
							</div>
							<div className="relative">
								<Input
									id="password"
									type={showPassword ? "text" : "password"}
									autoComplete={mode === "in" ? "current-password" : "new-password"}
									required
									minLength={8}
									value={password}
									onChange={(e) => setPassword(e.target.value)}
									className="pr-10"
								/>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									className="absolute inset-y-0 right-1 my-auto text-muted-foreground"
									aria-label={showPassword ? t.hidePassword : t.showPassword}
									onClick={() => setShowPassword((v) => !v)}
								>
									{showPassword ? <EyeOffIcon /> : <EyeIcon />}
								</Button>
							</div>
						</div>
						{mode === "up" ? (
							<div className="flex flex-col gap-1.5">
								<Label htmlFor="confirm-password">{t.confirmPassword}</Label>
								<Input
									id="confirm-password"
									type={showPassword ? "text" : "password"}
									autoComplete="new-password"
									required
									minLength={8}
									value={confirmPassword}
									onChange={(e) => setConfirmPassword(e.target.value)}
								/>
							</div>
						) : null}
						<Turnstile onToken={setCaptchaToken} />
						{error ? (
							<Alert variant="destructive">
								<AlertDescription>{error}</AlertDescription>
							</Alert>
						) : null}
						<Button type="submit" disabled={pending} className="w-full">
							{pending ? <Spinner /> : null}
							{pending ? t.pending : mode === "in" ? t.submitIn : t.submitUp}
						</Button>
					</form>
					<Link
						to="/verify-email"
						className="mt-4 block text-center text-sm text-muted-foreground transition hover:text-foreground"
					>
						{t.verifyLink}
					</Link>
					{secretaryLoginEnabled ? (
						<Link
							to="/login/secretary"
							className="mt-2 block text-center text-sm text-muted-foreground transition hover:text-foreground"
						>
							{t.secretaryLink}
						</Link>
					) : null}
					<Link
						to="/login/admin"
						className="mt-2 block text-center text-sm text-muted-foreground transition hover:text-foreground"
					>
						{t.adminLink}
					</Link>
				</CardContent>
			</Card>
		</div>
	);
}
