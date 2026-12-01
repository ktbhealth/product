// Demo dataset for `bun run db:seed -- --demo`: a small, coherent
// general-practice caseload for the admin@ktb.test doctor, so the
// walkthrough opens on populated lists instead of an empty workspace.
//
// Every consultation is an authored pt-BR synthetic dialogue from the
// eval cohort (@ktb/eval-consultation/ptbr) — never generated prose —
// and every patient is a synthetic record built around the first name
// the dialogue already uses. All rows are stored with synthetic=true.

export interface DemoPatient {
	/** Stable key the consultations below point at. */
	readonly key: string;
	readonly name: string;
	readonly gender: "female" | "male";
	readonly birthDate: string;
	readonly phone: string;
	readonly email: string;
	readonly addressLine: string;
	readonly addressNumber: string;
	readonly district: string;
	readonly city: string;
	readonly state: string;
	readonly postalCode: string;
	readonly motherName: string;
	readonly maritalStatus: string;
	readonly emergencyContactName: string;
	readonly emergencyContactRelationship: string;
	readonly emergencyContactPhone: string;
}

export interface DemoConsultation {
	/** Slug of the authored dialogue in PTBR_CONSULTATIONS. */
	readonly slug: string;
	readonly patient: string;
	/** When the visit happened, relative to the seed run. */
	readonly daysAgo: number;
	readonly hour: number;
	readonly minute: number;
	/** The doctor already confirmed the transcript against the audio. */
	readonly transcriptReviewed: boolean;
}

const patient = (
	key: string,
	name: string,
	gender: DemoPatient["gender"],
	birthDate: string,
	rest: Omit<DemoPatient, "key" | "name" | "gender" | "birthDate" | "email">,
): DemoPatient => ({
	key,
	name,
	gender,
	birthDate,
	email: `${key}@example.test`,
	...rest,
});

export const DEMO_PATIENTS: readonly DemoPatient[] = [
	patient("helena", "Helena Duarte", "female", "1987-03-14", {
		phone: "(11) 95550-0101",
		addressLine: "Rua das Acácias",
		addressNumber: "214",
		district: "Vila Mariana",
		city: "São Paulo",
		state: "SP",
		postalCode: "04101-000",
		motherName: "Regina Duarte Lopes",
		maritalStatus: "M",
		emergencyContactName: "Paulo Duarte",
		emergencyContactRelationship: "marido",
		emergencyContactPhone: "(11) 95550-0102",
	}),
	patient("marta", "Marta Azevedo", "female", "1954-08-22", {
		phone: "(11) 95550-0103",
		addressLine: "Avenida Jabaquara",
		addressNumber: "1830",
		district: "Saúde",
		city: "São Paulo",
		state: "SP",
		postalCode: "04046-400",
		motherName: "Olga Azevedo",
		maritalStatus: "W",
		emergencyContactName: "Cláudia Azevedo",
		emergencyContactRelationship: "filha",
		emergencyContactPhone: "(11) 95550-0104",
	}),
	patient("rui", "Rui Tavares", "male", "1979-11-05", {
		phone: "(11) 95550-0105",
		addressLine: "Rua Domingos de Morais",
		addressNumber: "977",
		district: "Vila Mariana",
		city: "São Paulo",
		state: "SP",
		postalCode: "04009-003",
		motherName: "Ivone Tavares",
		maritalStatus: "M",
		emergencyContactName: "Sandra Tavares",
		emergencyContactRelationship: "esposa",
		emergencyContactPhone: "(11) 95550-0106",
	}),
	patient("camila", "Camila Nogueira", "female", "1992-06-30", {
		phone: "(11) 95550-0107",
		addressLine: "Rua Vergueiro",
		addressNumber: "3185",
		district: "Vila Mariana",
		city: "São Paulo",
		state: "SP",
		postalCode: "04101-300",
		motherName: "Teresa Nogueira",
		maritalStatus: "S",
		emergencyContactName: "Teresa Nogueira",
		emergencyContactRelationship: "mãe",
		emergencyContactPhone: "(11) 95550-0108",
	}),
	patient("davi", "Davi Moreira", "male", "1975-02-18", {
		phone: "(11) 95550-0109",
		addressLine: "Rua Loefgren",
		addressNumber: "1120",
		district: "Vila Clementino",
		city: "São Paulo",
		state: "SP",
		postalCode: "04040-001",
		motherName: "Lourdes Moreira",
		maritalStatus: "M",
		emergencyContactName: "Aline Moreira",
		emergencyContactRelationship: "esposa",
		emergencyContactPhone: "(11) 95550-0110",
	}),
	patient("juraci", "Juraci Pimentel", "male", "1949-12-03", {
		phone: "(11) 95550-0111",
		addressLine: "Rua Luís Góis",
		addressNumber: "455",
		district: "Mirandópolis",
		city: "São Paulo",
		state: "SP",
		postalCode: "04043-050",
		motherName: "Benedita Pimentel",
		maritalStatus: "M",
		emergencyContactName: "Vera Pimentel",
		emergencyContactRelationship: "esposa",
		emergencyContactPhone: "(11) 95550-0112",
	}),
	patient("neusa", "Neusa Carvalho", "female", "1943-05-27", {
		phone: "(11) 95550-0113",
		addressLine: "Rua Pedro de Toledo",
		addressNumber: "602",
		district: "Vila Clementino",
		city: "São Paulo",
		state: "SP",
		postalCode: "04039-001",
		motherName: "Amélia Carvalho",
		maritalStatus: "W",
		emergencyContactName: "Marcos Carvalho",
		emergencyContactRelationship: "filho",
		emergencyContactPhone: "(11) 95550-0114",
	}),
	patient("ines", "Inês Barros", "female", "1989-09-09", {
		phone: "(11) 95550-0115",
		addressLine: "Rua Borges Lagoa",
		addressNumber: "1341",
		district: "Vila Clementino",
		city: "São Paulo",
		state: "SP",
		postalCode: "04038-034",
		motherName: "Lígia Barros",
		maritalStatus: "S",
		emergencyContactName: "Lígia Barros",
		emergencyContactRelationship: "mãe",
		emergencyContactPhone: "(11) 95550-0116",
	}),
	patient("nilo", "Nilo Ferraz", "male", "1981-04-12", {
		phone: "(11) 95550-0117",
		addressLine: "Rua França Pinto",
		addressNumber: "788",
		district: "Vila Mariana",
		city: "São Paulo",
		state: "SP",
		postalCode: "04016-034",
		motherName: "Dalva Ferraz",
		maritalStatus: "M",
		emergencyContactName: "Bianca Ferraz",
		emergencyContactRelationship: "esposa",
		emergencyContactPhone: "(11) 95550-0118",
	}),
	patient("lia", "Lia Santana", "female", "1995-01-21", {
		phone: "(11) 95550-0119",
		addressLine: "Rua Humberto I",
		addressNumber: "236",
		district: "Vila Mariana",
		city: "São Paulo",
		state: "SP",
		postalCode: "04018-030",
		motherName: "Sônia Santana",
		maritalStatus: "S",
		emergencyContactName: "Sônia Santana",
		emergencyContactRelationship: "mãe",
		emergencyContactPhone: "(11) 95550-0120",
	}),
];

/** Oldest first, so ids grow with time like a real caseload. The two
 * visits of the seed day stay unreviewed: they are the review queue the
 * walkthrough works through. */
export const DEMO_CONSULTATIONS: readonly DemoConsultation[] = [
	{
		slug: "card-colesterol-03",
		patient: "nilo",
		daysAgo: 10,
		hour: 9,
		minute: 20,
		transcriptReviewed: true,
	},
	{
		slug: "card-dor-toracica-01",
		patient: "davi",
		daysAgo: 8,
		hour: 15,
		minute: 40,
		transcriptReviewed: true,
	},
	{
		slug: "gp-lombalgia-03",
		patient: "marta",
		daysAgo: 6,
		hour: 10,
		minute: 5,
		transcriptReviewed: true,
	},
	{
		slug: "derm-rash-01",
		patient: "lia",
		daysAgo: 5,
		hour: 16,
		minute: 30,
		transcriptReviewed: true,
	},
	{
		slug: "card-pressao-01",
		patient: "juraci",
		daysAgo: 4,
		hour: 8,
		minute: 45,
		transcriptReviewed: true,
	},
	{
		slug: "gp-datas-code-switch-01",
		patient: "camila",
		daysAgo: 3,
		hour: 11,
		minute: 15,
		transcriptReviewed: false,
	},
	{
		slug: "gp-cefaleia-01",
		patient: "helena",
		daysAgo: 2,
		hour: 14,
		minute: 10,
		transcriptReviewed: false,
	},
	{
		slug: "gp-checkup-02",
		patient: "rui",
		daysAgo: 1,
		hour: 9,
		minute: 0,
		transcriptReviewed: false,
	},
	{
		slug: "geri-arritmia-01",
		patient: "neusa",
		daysAgo: 1,
		hour: 16,
		minute: 20,
		transcriptReviewed: false,
	},
	{
		slug: "psy-sonolencia-01",
		patient: "ines",
		daysAgo: 0,
		hour: 8,
		minute: 15,
		transcriptReviewed: false,
	},
	{
		slug: "ort-quadril-02",
		patient: "marta",
		daysAgo: 0,
		hour: 9,
		minute: 30,
		transcriptReviewed: false,
	},
];
