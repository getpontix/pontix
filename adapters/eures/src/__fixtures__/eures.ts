/**
 * Answers shaped like the EURES portal's live JSON (probed 2026-12-22) but written for the tests: every employer,
 * person, email and phone number below is invented (`example.com` and `example.org` are reserved for this, and the
 * names are German placeholders). The contact details are kept in on purpose so the tests can prove they never reach
 * a parser's output.
 */

/** Strings that must never appear in any parser output. */
export const FORBIDDEN = {
  personContacts: ["Erika", "Mustermann", "erika.mustermann@example.com", "151", "23456789", "1234567"],
  freeText: ["jobs@example.org", "7654321", "bewerbung@example.org", "+34 612 345 678", "612 345 678"],
};

export const SEARCH_ANSWER = {
  numberRecords: 61,
  jvs: [
    {
      title: "Produktionstechniker (m/w/d) - Spanien",
      description:
        "Beispiel Maschinenbau GmbH baut Anlagen in Linares. Ihre Aufgaben- Wartung der Anlagen- Schulung der Produktion. Fragen an jobs@example.org oder unter 030 7654321.",
      id: "MTAwMDEtMTAwNDExNDIzMS1TIDE",
      creationDate: 1796425131260,
      lastModificationDate: 1797893779008,
      numberOfPosts: 1,
      locationMap: { ES: ["ES61"] },
      euresFlag: false,
      jobCategoriesCodes: ["http://data.europa.eu/esco/occupation/00000000-0000-0000-0000-000000000001"],
      positionScheduleCodes: ["fulltime"],
      positionOfferingCode: "directhire",
      employer: { name: "Beispiel Maschinenbau GmbH", legalID: null, organisationSizeCode: null, website: "https://www.example.com", sectorCodes: [] },
      availableLanguages: ["de"],
      score: null,
      translationType: "FIRST_LANGUAGE",
      translations: {
        de: { title: "Produktionstechniker (m/w/d) - Spanien", description: "Beispiel Maschinenbau GmbH baut Anlagen in Linares." },
      },
    },
    {
      title: "Desarrollador web",
      description: "<p>Buscamos <b>desarrollador</b> web&nbsp;con experiencia.</p><p>CV a bewerbung@example.org</p>",
      id: "MTAwMDEtMTAwMzk1NDUwOC1TIDE",
      creationDate: 1796000000000,
      lastModificationDate: 1796100000000,
      numberOfPosts: 2,
      locationMap: { ES: ["ES30", "ES51"], PT: [] },
      positionScheduleCodes: ["flextime", "fulltime"],
      positionOfferingCode: null,
      employer: { name: "Ejemplo Software S.L.", website: null },
      availableLanguages: ["es", "en"],
      translations: {
        es: { title: "Desarrollador web", description: "<p>Buscamos <b>desarrollador</b> web&nbsp;con experiencia.</p><p>CV a bewerbung@example.org</p>" },
        en: { title: "Web developer", description: "We are looking for a web developer with experience. CV to bewerbung@example.org" },
      },
    },
    // A bare answer: nothing but an id.
    { id: "MTAwMDEtQkFSRS1JRC0wMDAxLVM" },
  ],
  facets: {},
};

/** A vacancy with two language profiles, written the way the portal writes them (the German one is the original). */
export const OFFER_ANSWER = {
  id: "MTAwMDEtMTAwNDExNDIzMS1TIDE",
  reference: "10001-1004114231-S",
  documentId: "10001-1004114231-S",
  creationDate: 1796425131260,
  lastModificationDate: 1797893779008,
  preferredLanguage: "de",
  jvProfiles: {
    de: {
      languageVersion: "de",
      title: "Produktionstechniker (m/w/d) - Spanien",
      description:
        "<p>Beispiel Maschinenbau GmbH baut Anlagen in Linares.</p><ul><li>Wartung der Anlagen</li><li>Schulung der Produktion</li></ul><p>Fragen an <b>jobs@example.org</b> oder unter +34 612 345 678.</p>",
      numberOfPosts: 2,
      positionOfferingCode: "directhire",
      positionScheduleCodes: ["fulltime"],
      employmentPeriod: { startDate: 1796342400000, startDateText: null, endDate: 1822348800000, endDateText: null, periodDescription: "Das Stellenangebot ist unbefristet" },
      immediateStartIndicator: true,
      requiredSkills: ["http://data.europa.eu/esco/skill/00000000-0000-0000-0000-0000000000aa"],
      workingLanguageCodes: ["de", "en"],
      locations: [
        { countryCode: "es", region: "es61", cityName: "Linares", postalCode: null, addressLines: [], buildingAddress: null },
        { countryCode: "es", region: null, cityName: null },
      ],
      requiredExperiences: [{ categoryCodes: [], measure: { value: 5, unitCode: "year" }, description: "" }],
      positionLanguages: [{ requiredSkillLevel: null, desiredSkillLevel: "b1", languageCode: "en", competencies: [{ code: "cef-speaking-interaction", score: "b1" }] }],
      employer: { name: "Beispiel Maschinenbau GmbH", legalID: null, organisationSizeCode: "medium-sizedenterprise", website: "https://www.example.com", sectorCodes: ["c26.3.0"], description: "" },
      applicationInstructions: [
        "\nGewünschte Bewerbungsarten: per E-Mail, über Internet\n\nInternetadresse: https://jobs.example.com/en/jobs/286\n\nAnruf unter 030 7654321 oder bewerbung@example.org\n\nDetails: <a href=\"https://www.example.org/jobsuche/jobdetail/10001-1004114231-S\" rel=\"nofollow\">10001-1004114231-S</a>\n",
      ],
      personContacts: [
        {
          givenName: "Erika",
          familyName: "Mustermann",
          communications: {
            addresses: [{ countryCode: "de", region: "deg05", cityName: null, postalCode: null, addressLines: ["Beispiel Maschinenbau GmbH, Musterstrasse 1, 99999 Musterstadt"], buildingAddress: null }],
            telephoneNumbers: [{ areaDialing: "30", countryDialing: "+49", dialNumber: "1234567" }],
            mobileTelephoneNumbers: [{ areaDialing: "151", countryDialing: "+49", dialNumber: "23456789" }],
            faxNumbers: [],
            emails: [{ uri: "erika.mustermann@example.com" }],
            webProfiles: [],
          },
        },
      ],
    },
    en: {
      languageVersion: "en",
      title: "Production technician (m/f/d) - Spain",
      description: "<p>Beispiel Maschinenbau GmbH builds plants in Linares.</p>",
      numberOfPosts: 2,
      positionScheduleCodes: ["fulltime"],
      locations: [{ countryCode: "es", region: "es61", cityName: "Linares" }],
      employer: { name: "Beispiel Maschinenbau GmbH", website: "https://www.example.com", sectorCodes: [] },
      applicationInstructions: ["Use the contact details below."],
      personContacts: [{ givenName: "Erika", familyName: "Mustermann", communications: { emails: [{ uri: "erika.mustermann@example.com" }] } }],
    },
  },
  translationType: "FIRST_LANGUAGE",
  translation: null,
};
