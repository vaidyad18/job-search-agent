/** Deterministic skill detection — a fallback when AI is unavailable, and a cross-check for AI output. */
const SKILLS = [
  'JavaScript', 'TypeScript', 'Python', 'Java', 'Go', 'Golang', 'Rust', 'C++', 'C#', 'Ruby', 'PHP', 'Kotlin', 'Swift', 'Scala', 'Elixir', 'SQL',
  'React', 'React Native', 'Next.js', 'Vue', 'Angular', 'Svelte', 'Redux', 'Tailwind', 'HTML', 'CSS', 'Sass',
  'Node.js', 'Express', 'NestJS', 'Django', 'Flask', 'FastAPI', 'Spring', 'Spring Boot', 'Rails', 'Laravel', '.NET', 'GraphQL', 'REST', 'gRPC',
  'MySQL', 'PostgreSQL', 'MongoDB', 'Redis', 'SQLite', 'DynamoDB', 'Cassandra', 'Elasticsearch', 'Kafka', 'RabbitMQ', 'Snowflake', 'BigQuery',
  'AWS', 'GCP', 'Azure', 'Docker', 'Kubernetes', 'Terraform', 'Linux', 'CI/CD', 'Jenkins', 'GitHub Actions', 'Git', 'Nginx', 'Serverless',
  'Machine Learning', 'Deep Learning', 'NLP', 'LLM', 'PyTorch', 'TensorFlow', 'scikit-learn', 'Pandas', 'NumPy', 'Spark', 'Airflow', 'LangChain',
  'Microservices', 'System Design', 'Distributed Systems', 'Data Structures', 'Algorithms', 'Jest', 'Cypress', 'Playwright', 'Selenium', 'Figma',
];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = SKILLS.map((s) => [s, new RegExp(`(^|[^A-Za-z0-9+#.])${escape(s)}(?![A-Za-z0-9+#])`, s.length <= 3 ? '' : 'i')]);

export function detectSkills(text) {
  const found = new Set();
  for (const [name, re] of PATTERNS) if (re.test(text)) found.add(name === 'Golang' ? 'Go' : name);
  return [...found];
}

/** "3+ years", "2-4 years", "minimum of 5 years" → { min, max, text } */
export function detectExperience(text) {
  const m =
    text.match(/(\d{1,2})\s*(?:\+|plus)?\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*(?:years|yrs)/i) || text.match(/(?:minimum of |at least |min\.? )?(\d{1,2})\s*\+?\s*(?:years|yrs)/i);
  if (!m) return { min: null, max: null, text: null };
  return { min: Number(m[1]), max: m[2] ? Number(m[2]) : null, text: m[0].trim() };
}
