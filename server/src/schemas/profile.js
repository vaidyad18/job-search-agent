import { z } from 'zod';
import { optStr, optUrl, strList, partialDate } from './common.js';
import { EXPERIENCE_TYPES } from '../db/enums.js';

export const EXPERIENCE_LEVELS = ['student', 'fresher', 'junior', 'mid', 'senior', 'lead'];

export const basicsSchema = z
  .object({
    full_name: optStr(200),
    headline: optStr(300),
    summary: optStr(5000),
    email: optStr(320).refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Invalid email'),
    phone: optStr(50),
    location: optStr(200),
    links: z.array(z.object({ label: z.string().trim().min(1).max(50), url: z.string().trim().url().max(2000) })).max(20).default([]),
    preferred_roles: strList(30, 100),
    preferred_locations: strList(30, 100),
    experience_level: z.enum(EXPERIENCE_LEVELS).nullish().transform((v) => v ?? null),
    years_of_experience: z.number().min(0).max(60).nullish().transform((v) => v ?? null),
  })
  .partial();
// Note: basicsSchema is fully optional for imports; PATCH requests use patchOf(basicsSchema).

export const skillSchema = z.object({ name: z.string().trim().min(1).max(100), category: optStr(50) });

export const experienceSchema = z.object({
  type: z.enum(EXPERIENCE_TYPES).default('work'),
  company: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  location: optStr(200),
  start_date: partialDate(),
  end_date: partialDate(),
  bullets: strList(30, 1000),
  technologies: strList(50, 100),
});

export const projectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: optStr(3000),
  technologies: strList(50, 100),
  bullets: strList(30, 1000),
  url: optUrl(),
  repo_url: optUrl(),
});

export const educationSchema = z.object({
  institution: z.string().trim().min(1).max(300),
  degree: optStr(200),
  field: optStr(200),
  start_date: partialDate(),
  end_date: partialDate(),
  grade: optStr(50),
});

export const achievementSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: optStr(2000),
  date: partialDate(),
  url: optUrl(),
});

/** Section registry: drives the generic CRUD routes, repository and import. */
export const PROFILE_SECTIONS = {
  skills: { table: 'profile_skills', schema: skillSchema, json: [] },
  experiences: { table: 'profile_experiences', schema: experienceSchema, json: ['bullets', 'technologies'] },
  projects: { table: 'profile_projects', schema: projectSchema, json: ['technologies', 'bullets'] },
  education: { table: 'profile_education', schema: educationSchema, json: [] },
  achievements: { table: 'profile_achievements', schema: achievementSchema, json: [] },
};
export const SECTION_NAMES = Object.keys(PROFILE_SECTIONS);

/** Shape of a full profile import (from reviewed AI extraction). */
export const profileImportSchema = z.object({
  mode: z.enum(['merge', 'replace']).default('merge'),
  basics: basicsSchema.default({}),
  skills: z.array(skillSchema).max(200).default([]),
  experiences: z.array(experienceSchema).max(50).default([]),
  projects: z.array(projectSchema).max(50).default([]),
  education: z.array(educationSchema).max(20).default([]),
  achievements: z.array(achievementSchema).max(50).default([]),
});
