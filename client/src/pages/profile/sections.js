const dates = (i) => [i.start_date, i.end_date || (i.start_date ? 'Present' : null)].filter(Boolean).join(' – ');

export const SECTIONS = {
  experiences: {
    title: 'Experience & Internships',
    singular: 'experience',
    fields: [
      { name: 'type', label: 'Type', type: 'select', required: true, options: [{ value: 'work', label: 'Work' }, { value: 'internship', label: 'Internship' }] },
      { name: 'company', label: 'Company', required: true },
      { name: 'title', label: 'Title', required: true },
      { name: 'location', label: 'Location' },
      { name: 'start_date', label: 'Start', placeholder: 'YYYY-MM' },
      { name: 'end_date', label: 'End', placeholder: 'YYYY-MM (blank = present)' },
      { name: 'bullets', label: 'Highlights', type: 'lines', hint: 'One per line. Keep these factual — outreach messages quote them.' },
      { name: 'technologies', label: 'Technologies', type: 'tags', wide: true, hint: 'Comma-separated' },
    ],
    defaults: { type: 'work' },
    primary: (i) => `${i.title} · ${i.company}`,
    secondary: (i) => [i.type === 'internship' ? 'Internship' : null, dates(i), i.location].filter(Boolean).join(' · '),
  },
  projects: {
    title: 'Projects',
    singular: 'project',
    fields: [
      { name: 'name', label: 'Name', required: true },
      { name: 'url', label: 'Live URL', placeholder: 'https://' },
      { name: 'repo_url', label: 'Repository URL', placeholder: 'https://github.com/…' },
      { name: 'description', label: 'Description', type: 'textarea', rows: 3 },
      { name: 'bullets', label: 'Highlights', type: 'lines' },
      { name: 'technologies', label: 'Technologies', type: 'tags', wide: true },
    ],
    primary: (i) => i.name,
    secondary: (i) => (i.technologies || []).join(', '),
  },
  education: {
    title: 'Education',
    singular: 'education',
    fields: [
      { name: 'institution', label: 'Institution', required: true, wide: true },
      { name: 'degree', label: 'Degree', placeholder: 'B.Tech' },
      { name: 'field', label: 'Field', placeholder: 'Computer Science' },
      { name: 'start_date', label: 'Start', placeholder: 'YYYY' },
      { name: 'end_date', label: 'End', placeholder: 'YYYY' },
      { name: 'grade', label: 'Grade / CGPA' },
    ],
    primary: (i) => i.institution,
    secondary: (i) => [[i.degree, i.field].filter(Boolean).join(', '), dates(i), i.grade].filter(Boolean).join(' · '),
  },
  achievements: {
    title: 'Achievements',
    singular: 'achievement',
    fields: [
      { name: 'title', label: 'Title', required: true, wide: true },
      { name: 'date', label: 'Date', placeholder: 'YYYY-MM' },
      { name: 'url', label: 'URL', placeholder: 'https://' },
      { name: 'description', label: 'Description', type: 'textarea', rows: 3 },
    ],
    primary: (i) => i.title,
    secondary: (i) => [i.date, i.description].filter(Boolean).join(' · '),
  },
};
