/**
 * Trimmed captures of Tecnoempleo's own pages (2026-12-21, no account): three real result cards (a remote one the
 * site marks as updated, a remote one, and a hybrid one in Madrid), the pagination of a results page, and the
 * `JobPosting` data and the facts list of one offer, with the description cut short. Public job ads: no personal
 * data beyond company names. Scripts, tracking and base64 placeholder images were dropped.
 *
 * `EMPTY_PAGE_HTML` and `LAST_PAGE_NAV` are written by hand to the same markup (no empty or last page was captured).
 */

export const CARD_UST = `<div class="p-3 border rounded mb-3 bg-white" style="cursor: pointer;" onclick="location.href='https://www.tecnoempleo.com/senior-full-stack-engineer-java-react-ust/spring-boot-aws/rf-0bdf12de823403add440'">
						<div class="row fs--15">
							<div class="col-2 col-md-3 col-lg-2 d-none d-md-block">
																		<figure class="px-1 py-3 mt-1 text-center bg-light-radial rounded">
											<img data-src="https://www.tecnoempleo.com/logotipos/206894.png?02" alt="Logo UST" class="max-h-100 h-100 bg-suprime lazy"  title="Logo UST">
										</figure>
																	</div>
							<div class="col-2 col-md-3 col-lg-2 d-inline-block d-md-none">
																		<img data-src="https://www.tecnoempleo.com/logotipos/206894.png?02" alt="Logo UST" class="lazy" width="50" height="50"  title="Logo UST">
																	</div>
							<div class="col-10 col-md-9 col-lg-7">
								<h3 class="fs-5 mb-2">
																		<a href="https://www.tecnoempleo.com/senior-full-stack-engineer-java-react-ust/spring-boot-aws/rf-0bdf12de823403add440" class="font-weight-bold text-cyan-700" title="Senior Full Stack Engineer - Java / React">
										Senior Full Stack Engineer - Java / React									</a>
								</h3>
																		<a title="Ofertas de Empleo UST" href="https://www.tecnoempleo.com/ust-trabajo" class="text-primary link-muted">UST</a>
								<span class="d-block d-lg-none text-gray-800">
									<b>100% remoto</b> - 21/12/2026										<span class="badge badge-warning ml-1 lead fs--11">Actualizada</span>
																		</span>
								<span class="hidden-md-down text-gray-800">
									<br>¡Seguimos buscando talento…y nos encantaría que te unieras a nuestro equipo!
Para que nos conozcas algo mejor, UST es una multinacional norteamericana certificada como ...<br><span class="badge bg-gray-500 mx-1">Java</span><span class="badge bg-gray-500 mx-1">Spring Boot</span><span class="badge bg-danger text-white mx-1">React</span>								</span>
							</div>
							<div class="col-12 col-lg-3 text-gray-700 pt-2 text-right hidden-md-down">
								21/12/2026									<span class="badge badge-warning ml-1 lead fs--11">Actualizada</span>
									<br><br><b>100% remoto</b><br>Programador<br>							</div>
						</div>
					</div>`;

export const CARD_SELTIME = `<div class="p-3 border rounded mb-3 bg-white" style="cursor: pointer;" onclick="location.href='https://www.tecnoempleo.com/desarrolladores-full-stack-react-nodejs-seltime/drupal/rf-69c6116ed2fc931ef643'">
						<div class="row fs--15">
							<div class="col-2 col-md-3 col-lg-2 d-none d-md-block">
																		<figure class="px-1 py-3 mt-1 text-center bg-light-radial rounded">
											<img data-src="https://www.tecnoempleo.com/logotipos/168904.png?02" alt="Logo Seltime" class="max-h-100 h-100 bg-suprime lazy"  title="Logo Seltime">
										</figure>
																	</div>
							<div class="col-2 col-md-3 col-lg-2 d-inline-block d-md-none">
																		<img data-src="https://www.tecnoempleo.com/logotipos/168904.png?02" alt="Logo Seltime" class="lazy" width="50" height="50"  title="Logo Seltime">
																	</div>
							<div class="col-10 col-md-9 col-lg-7">
								<h3 class="fs-5 mb-2">
																		<a href="https://www.tecnoempleo.com/desarrolladores-full-stack-react-nodejs-seltime/drupal/rf-69c6116ed2fc931ef643" class="font-weight-bold text-cyan-700" title="Desarrolladores Full Stack - React / Node.js">
										Desarrolladores Full Stack - React / Node.js									</a>
								</h3>
																		<a title="Ofertas de Empleo Seltime" href="https://www.tecnoempleo.com/seltime-trabajo" class="text-primary link-muted">Seltime</a>
								<span class="d-block d-lg-none text-gray-800">
									<b>100% remoto</b> - 18/12/2026								</span>
								<span class="hidden-md-down text-gray-800">
									<br>SELTIME compañía española en proceso de expansión, líder en dar soluciones tecnológicas específicas a cada cliente y un trato personalizado a nuestros técnicos.
...<br><span class="badge bg-danger text-white mx-1">React</span><span class="badge bg-gray-500 mx-1">Nodejs</span><span class="badge bg-gray-500 mx-1">Drupal</span>								</span>
							</div>
							<div class="col-12 col-lg-3 text-gray-700 pt-2 text-right hidden-md-down">
								18/12/2026<br><br><b>100% remoto</b><br>Analista Programador<br>							</div>
						</div>
					</div>`;

export const CARD_HYBRID = `<div class="p-3 border rounded mb-3 bg-white" style="cursor: pointer;" onclick="location.href='https://www.tecnoempleo.com/programador-web-react-nodejs-javascript-invoin/nodejs/rf-2a2d1286f2c3d30a0e40'">
						<div class="row fs--15">
							<div class="col-2 col-md-3 col-lg-2 d-none d-md-block">
																		<figure class="px-1 py-3 mt-1 text-center bg-light-radial rounded">
											<img data-src="https://www.tecnoempleo.com/logotipos/154669.png?01" alt="Logo Invoin" class="max-h-100 h-100 bg-suprime lazy"  title="Logo Invoin">
										</figure>
																	</div>
							<div class="col-2 col-md-3 col-lg-2 d-inline-block d-md-none">
																		<img data-src="https://www.tecnoempleo.com/logotipos/154669.png?01" alt="Logo Invoin" class="lazy" width="50" height="50"  title="Logo Invoin">
																	</div>
							<div class="col-10 col-md-9 col-lg-7">
								<h3 class="fs-5 mb-2">
																		<a href="https://www.tecnoempleo.com/programador-web-react-nodejs-javascript-invoin/nodejs/rf-2a2d1286f2c3d30a0e40" class="font-weight-bold text-cyan-700" title="Programador/a Web - React, Node.js y JavaScript">
										Programador/a Web - React, Node.js y JavaScript									</a>
								</h3>
																		<a title="Ofertas de Empleo Invoin" href="https://www.tecnoempleo.com/invoin-trabajo" class="text-primary link-muted">Invoin</a>
								<span class="d-block d-lg-none text-gray-800">
									<b>Madrid</b> (Híbrido) - 18/12/2026								</span>
								<span class="hidden-md-down text-gray-800">
									<br>En Grupo INVOIN, buscamos incorporar un/a Programador/a Web con conocimientos de React, Node.js y JavaScript para participar en proyectos de Sistemas Inteligentes de ...<br><span class="badge bg-danger text-white mx-1">React</span><span class="badge bg-gray-500 mx-1">Node.js</span><span class="badge bg-gray-500 mx-1">JavaScript</span>								</span>
							</div>
							<div class="col-12 col-lg-3 text-gray-700 pt-2 text-right hidden-md-down">
								18/12/2026<br><br><b>Madrid</b> (Híbrido)<br>Programador<br>							</div>
						</div>
					</div>`;

const NAV_PAGE_1 = `<nav aria-label="pagination"><ul class="pagination pagination-pill justify-content-end justify-content-center justify-content-md-end"><li class='page-item active' aria-current='page'><a href='#' class='page-link text-dark'>1</a></li><li class='page-item'><a class='page-link' href='https://www.tecnoempleo.com/ofertas-trabajo/?te=react&amp;pr=,29,&amp;pagina=2' >2</a></li><li class='page-item'><a class='page-link' href='https://www.tecnoempleo.com/ofertas-trabajo/?te=react&amp;pr=,29,&amp;pagina=2' >siguiente</a></li></ul></nav>`;

export const LAST_PAGE_NAV = `<nav aria-label="pagination"><ul class="pagination pagination-pill justify-content-end justify-content-center justify-content-md-end"><li class='page-item'><a class='page-link' href='https://www.tecnoempleo.com/ofertas-trabajo/?te=react&amp;pr=,29,' >1</a></li><li class='page-item active' aria-current='page'><a href='#' class='page-link text-dark'>2</a></li></ul></nav>`;

/** A results page around some cards, shaped like the site's: the heading with the count, the cards, the counter and the pagination. */
export function searchPageHtml(cards: string[], nav: string = NAV_PAGE_1, total: number = 56): string {
  return `<html><body><div class="container">
<h1 class="h4 h6-xs text-center my-4">${total} Ofertas Trabajo de react en Entre ríos</h1>
${cards.join("\n")}
1-${cards.length} de <b>${total}</b> Ofertas de Empleo${nav}
</div></body></html>`;
}

export const SEARCH_PAGE_HTML = searchPageHtml([CARD_UST, CARD_SELTIME, CARD_HYBRID]);

export const EMPTY_PAGE_HTML = `<html><body><div class="container">
<h1 class="h4 h6-xs text-center my-4">0 Ofertas Trabajo de zzzz</h1>
<p>No se han encontrado ofertas con los criterios seleccionados.</p>
</div></body></html>`;

/** The offer's embedded `JobPosting` data. */
export const JOB_POSTING = {
  "@context": "http://schema.org/",
  "@type": "JobPosting",
  "title": "Senior Full Stack Engineer - Java / React",
  "description": "Seguimos buscando talentoy nos encantaría que te unieras a nuestro equipo  Para que nos conozcas algo mejor UST es una multinacional norteamericana certificada como Top Employer y Great Place to Work con más de 35.000 empleados a nivel global y con presencia en más de 35 países. Somos líderes en servicios de tecnología digital y proporcionamos soluciones tecnológicas de gran alcance a grandes compañías.  Qué",
  "identifier": {
    "@type": "PropertyValue",
    "name": "UST",
    "value": "206894"
  },
  "datePosted": "2026-12-21",
  "directApply": "True",
  "employmentType": "FULL_TIME",
  "hiringOrganization": {
    "@type": "Organization",
    "name": "UST",
    "logo": "https://www.tecnoempleo.com/logotipos/206894.png?02"
  },
  "jobLocation": {
    "@type": "Place",
    "address": {
      "@type": "PostalAddress",
      "addressCountry": "ES",
      "addressLocality": "Madrid",
      "addressRegion": "Madrid"
    }
  },
  "jobLocationType": "TELECOMMUTE",
  "applicantLocationRequirements": {
    "@type": "Country",
    "name": "Spain"
  }
} as const;

export const FACTS_LIST_HTML = `<ul class="list-unstyled mb-0 fs--15">
						<li class="list-item clearfix border-bottom py-2">
							<span class="float-end">
								100% En remoto							</span>
							<div class="badge badge-secondary badge-soft badge-ico-sm rounded-circle float-start">
								<i class="fi fi-pin"></i>
							</div>
							<span class="d-inline-block px-2">Ubicación</span>
						</li>
						<li class="list-item clearfix border-bottom py-2">
							<span class="float-end">
							Programador 							</span>
							<div class="badge badge-secondary badge-soft badge-ico-sm rounded-circle float-start">
								<i class="fi fi-users"></i>
							</div>
							<span class="d-inline-block px-2">Funciones</span>
						</li>
						<li class="list-item clearfix border-bottom py-2">
							<span class="float-end">
							Jornada completa							</span>
							<div class="badge badge-secondary badge-soft badge-ico-sm rounded-circle float-start">
								<i class="fi fi-calendar"></i>
							</div>
							<span class="d-inline-block px-2">Jornada</span>
						</li>
						<li class="list-item clearfix border-bottom py-2">
							<span class="float-end">
							Más de 5 años							</span>
							<div class="badge badge-secondary badge-soft badge-ico-sm rounded-circle float-start">
								<i class="fi fi-shield-ok"></i>
							</div>
							<span class="d-inline-block px-2">Experiencia</span>
						</li>
						<li class="list-item clearfix border-bottom py-2">
							<span class="float-end">
							Indefinido							</span>
							<div class="badge badge-secondary badge-soft badge-ico-sm rounded-circle float-start">
								<i class="fi fi-task-list"></i>
							</div>
							<span class="d-inline-block px-2">Tipo contrato</span>
						</li>
						<li class="list-item clearfix py-2 mb-3 mt-1">
							<span class="float-end">
																			<a href="https://www.tecnoempleo.com/ofertas-trabajo/java"
											   title="Ofertas de Empleo de Java">
												<button type="button" class="btn btn-primary btn-soft p-1 fs--14 mx-1">
													Java												</button>
											</a>
																						<a href="https://www.tecnoempleo.com/ofertas-trabajo/spring-boot"
											   title="Ofertas de Empleo de Spring Boot">
												<button type="button" class="btn btn-primary btn-soft p-1 fs--14 mx-1">
													Spring Boot												</button>
											</a>
																						<a href="https://www.tecnoempleo.com/ofertas-trabajo/react"
											   title="Ofertas de Empleo de React">
												<button type="button" class="btn btn-primary btn-soft p-1 fs--14 mx-1">
													React												</button>
											</a>
																						<a href="https://www.tecnoempleo.com/ofertas-trabajo/aws"
											   title="Ofertas de Empleo de AWS">
												<button type="button" class="btn btn-primary btn-soft p-1 fs--14 mx-1">
													AWS												</button>
											</a>
																						<span class="bg-primary-soft p-1 fs--14 mx-1">
												Node.js.											</span>
							</span>
						</li>
					</ul>`;

export const OFFER_URL = "https://www.tecnoempleo.com/senior-full-stack-engineer-java-react-ust/spring-boot-aws/rf-0bdf12de823403add440";

/** The site's header menu: an unlabelled `list-unstyled` list that comes before the facts list on every page. */
export const HEADER_LIST_HTML = `<ul class="list-inline list-unstyled mb-0 d-flex align-items-end">
	<li class="list-inline-item"><a href="https://www.tecnoempleo.com/ofertas-trabajo/">Ofertas</a></li>
	<li class="list-inline-item"><button type="button" class="btn btn-sm">Acceso</button></li>
</ul>`;

/** The description block an offer page shows, with the punctuation its `JobPosting` description loses. */
export const DESCRIPTION_HTML = `<div itemprop="description" class="mt-4">
					<h2 class="h5 h6-xs text-gray-800">
						Descripción de la oferta de empleo					</h2>
					<div class="fs--16 text-gray-800">
						Seguimos buscando talento, y nos encantaría que te unieras a nuestro equipo.<br/><br/>¿Qué buscamos?<br/>- Java &amp; React.
					</div>
				</div>`;

/** An offer page around a `JobPosting` object, a facts list and a description block, after the site's header menu. */
export function offerPageHtml(posting: unknown = JOB_POSTING, facts: string = FACTS_LIST_HTML, description: string = DESCRIPTION_HTML): string {
  return `<html><body>${HEADER_LIST_HTML}<h1 itemprop="title" class="h3 h5-xs mb-2">Offer</h1>${description}${facts}
<script type="application/ld+json"> ${JSON.stringify(posting, null, 2)}
</script></body></html>`;
}

export const OFFER_PAGE_HTML = offerPageHtml();
