/**
 * Matching vocabulary: small, data-only tables (no logic), so they are easy to review and extend.
 *
 * - TITLE_ABBREVIATIONS: token-level rewrites applied to every title and target role before comparison.
 * - ROLE_FAMILIES: groups of equivalent job titles. A title belongs to a family when it contains one of the family's
 *   phrases (after normalization). `parent` links a specialisation to a broader family (backend → software).
 * - SKILL_ALIASES: other spellings of a skill, mapped to one canonical name. Skills not listed here still match by
 *   their own name (the user's preferred skills can be any text).
 * - LOCATION_ALIASES: other names for a place, and regions that cover several cities.
 *
 * To support a new role: add a family (or phrases to an existing one). Nothing else needs to change.
 * A phrase must name the role, not only the role noun: "programmer" / "developer" alone normalize to "engineer" and would
 * put every title in the family.
 */

/** Token rewrites: "Sr. SDE II" → "senior software engineer ii". Applied after lower-casing and punctuation removal. */
export const TITLE_ABBREVIATIONS = {
  sr: 'senior',
  snr: 'senior',
  jr: 'junior',
  sde: 'software engineer',
  swe: 'software engineer',
  sdet: 'test engineer',
  dev: 'developer',
  devs: 'developers',
  engg: 'engineer',
  eng: 'engineer',
  mgr: 'manager',
  fe: 'frontend',
  be: 'backend',
  ml: 'machine learning',
  ai: 'artificial intelligence',
  qa: 'quality assurance',
  nodejs: 'node',
  reactjs: 'react',
  golang: 'go',
};

/** Multi-word rewrites applied before tokenising ("front end" → "frontend"). */
export const PHRASE_REWRITES = [
  [/\bfront[\s-]?end\b/g, 'frontend'],
  [/\bback[\s-]?end\b/g, 'backend'],
  [/\bfull[\s-]?stack\b/g, 'fullstack'],
  [/\bnode\.?js\b/g, 'node'],
  [/\breact\.?js\b/g, 'react'],
  [/\bvue\.?js\b/g, 'vue'],
  [/\bsoftware development engineer\b/g, 'software engineer'],
  [/\bsite reliability\b/g, 'sre'],
  [/\bserver[\s-]side\b/g, 'backend'],
];

/** Role nouns treated as equivalent: "Backend Developer" == "Backend Engineer" == "Backend Programmer". */
export const ROLE_NOUNS = ['engineer', 'developer', 'programmer', 'dev'];

/** Words that describe level, not the role. Ignored when comparing roles (but kept for duplicate detection). */
export const LEVEL_WORDS = ['senior', 'junior', 'lead', 'staff', 'principal', 'associate', 'intern', 'trainee', 'graduate', 'entry', 'level', 'mid', 'i', 'ii', 'iii', 'iv', '1', '2', '3', '4'];

/**
 * Role families. Phrases are written in normalized form (after TITLE_ABBREVIATIONS / PHRASE_REWRITES and with the
 * role noun unified to "engineer"), e.g. "node engineer" covers "Node.js Developer" and "NodeJS Engineer".
 */
export const ROLE_FAMILIES = [
  { id: 'software', label: 'software engineering', phrases: ['software engineer', 'application engineer', 'software'] },
  { id: 'backend', label: 'backend engineering', parent: 'software', phrases: ['backend', 'api engineer', 'node engineer', 'java engineer', 'go engineer', 'python engineer', 'django engineer', 'spring engineer', 'ruby engineer', 'rails engineer', 'php engineer', 'dotnet engineer', 'net engineer', 'scala engineer'] },
  { id: 'frontend', label: 'frontend engineering', parent: 'software', phrases: ['frontend', 'ui engineer', 'react engineer', 'angular engineer', 'vue engineer', 'javascript engineer', 'web engineer', 'web ui'] },
  { id: 'fullstack', label: 'full-stack engineering', parent: 'software', phrases: ['fullstack', 'mern', 'mean stack'] },
  { id: 'mobile', label: 'mobile engineering', parent: 'software', phrases: ['mobile', 'android', 'ios', 'react native', 'flutter', 'swift engineer', 'kotlin engineer'] },
  { id: 'data_engineering', label: 'data engineering', parent: 'software', phrases: ['data engineer', 'pyspark', 'spark engineer', 'etl', 'big data', 'data platform', 'analytics engineer', 'databricks'] },
  { id: 'data_science', label: 'data science and machine learning', phrases: ['data scientist', 'machine learning', 'artificial intelligence engineer', 'deep learning', 'nlp', 'computer vision', 'applied scientist', 'llm'] },
  { id: 'devops', label: 'DevOps and infrastructure', parent: 'software', phrases: ['devops', 'sre', 'platform engineer', 'infrastructure engineer', 'cloud engineer', 'reliability engineer', 'build engineer', 'release engineer'] },
  { id: 'qa', label: 'quality and testing', phrases: ['quality assurance', 'test engineer', 'test automation', 'automation tester', 'tester'] },
  { id: 'security', label: 'security engineering', phrases: ['security engineer', 'appsec', 'infosec', 'security analyst'] },
  { id: 'data_analysis', label: 'data analysis', phrases: ['data analyst', 'business analyst', 'bi engineer', 'business intelligence'] },
  { id: 'product', label: 'product management', phrases: ['product manager', 'product owner'] },
  { id: 'design', label: 'design', phrases: ['product designer', 'ux designer', 'ui designer', 'ux researcher', 'visual designer'] },
];

/** Canonical skill → other spellings. Keep it to real aliases; everything else matches by name. */
export const SKILL_ALIASES = {
  'Node.js': ['node', 'nodejs', 'node js'],
  JavaScript: ['javascript', 'ecmascript', 'es6'],
  TypeScript: ['typescript'],
  React: ['react.js', 'reactjs'],
  'Vue': ['vue.js', 'vuejs'],
  'Next.js': ['nextjs', 'next js'],
  Express: ['express.js', 'expressjs'],
  Go: ['golang'],
  PostgreSQL: ['postgres', 'postgresql', 'psql'],
  MySQL: ['mysql'],
  MongoDB: ['mongo', 'mongodb'],
  Kubernetes: ['k8s'],
  Spark: ['apache spark'],
  PySpark: ['pyspark'],
  '.NET': ['dotnet', '.net core', 'asp.net'],
  'C#': ['c sharp', 'csharp'],
  AWS: ['amazon web services'],
  GCP: ['google cloud', 'google cloud platform'],
  'CI/CD': ['ci cd', 'continuous integration'],
  'Machine Learning': ['ml'],
  'Spring Boot': ['springboot'],
};

/** Extra skills to look for in job text, beyond the job-extraction skill list (services/jobs/keywords.js). */
export const EXTRA_SKILLS = ['PySpark', 'Hadoop', 'Hive', 'Databricks', 'dbt', 'Flink', 'Flutter', 'Android', 'iOS', 'Kotlin', 'Swift', 'Power BI', 'Tableau', 'Excel', 'Prisma', 'Sequelize', 'Mongoose', 'Socket.io', 'WebSockets', 'Webpack', 'Vite', 'Microservices', 'Java EE', 'Hibernate', 'JUnit', 'Pytest', 'Ansible', 'Prometheus', 'Grafana', 'Datadog', 'Celery', 'OpenAI', 'Ollama'];

/** Place → other names / the cities a region covers. Keys are what the user might type; values are lower-case. */
export const LOCATION_ALIASES = {
  bengaluru: ['bangalore', 'bengaluru'],
  bangalore: ['bangalore', 'bengaluru'],
  gurugram: ['gurgaon', 'gurugram'],
  gurgaon: ['gurgaon', 'gurugram'],
  mumbai: ['mumbai', 'bombay', 'navi mumbai', 'thane'],
  chennai: ['chennai', 'madras'],
  kolkata: ['kolkata', 'calcutta'],
  'delhi ncr': ['delhi', 'new delhi', 'ncr', 'noida', 'greater noida', 'gurugram', 'gurgaon', 'ghaziabad', 'faridabad'],
  ncr: ['delhi', 'new delhi', 'ncr', 'noida', 'greater noida', 'gurugram', 'gurgaon', 'ghaziabad', 'faridabad'],
  delhi: ['delhi', 'new delhi'],
  'bay area': ['san francisco', 'sf', 'oakland', 'san jose', 'palo alto', 'mountain view', 'sunnyvale', 'menlo park', 'redwood city', 'bay area'],
  'new york': ['new york', 'nyc', 'brooklyn', 'manhattan'],
  usa: ['united states', 'usa', 'us'],
  'united states': ['united states', 'usa', 'us'],
  uk: ['united kingdom', 'uk', 'england', 'london'],
};
