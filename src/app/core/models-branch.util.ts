import { ModelCategory, ModelsBranch } from './models.types';

export const MODELS_BRANCH_KEY = 'ille_models_branch';

/**
 * Reserved "Members" catalogue (home page + /models/members, men and women mixed).
 * Internal id stays 'students' so existing profiles keep their category; shown everywhere as "Members".
 */
export const STUDENTS_CATEGORY_ID = 'students';

export const STUDENTS_CATEGORY_NAME = 'Members';

/** Members and students are the same group. */
export const MEMBERS_CATEGORY_ID = STUDENTS_CATEGORY_ID;

export const MEMBERS_CATEGORY_NAME = STUDENTS_CATEGORY_NAME;

/** Public URL segment for the Members page. */
export const MEMBERS_URL_SEGMENT = 'members';

export function setModelsBranch(branch: ModelsBranch): void {
  sessionStorage.setItem(MODELS_BRANCH_KEY, branch);
}

export function getModelsBranch(): ModelsBranch | null {
  const stored = sessionStorage.getItem(MODELS_BRANCH_KEY);
  return stored === 'men' || stored === 'women' ? stored : null;
}

export function isBranchTab(value: string | null | undefined): value is ModelsBranch {
  return value === 'men' || value === 'women';
}

export function isBranchCategory(id: string): boolean {
  return id === 'men' || id === 'women';
}

export function isStudentsCategory(id: string | null | undefined): boolean {
  return id === STUDENTS_CATEGORY_ID;
}

/** True for the Members catalogue (also accepts the URL segment 'members'). */
export function isMembersCategory(id: string | null | undefined): boolean {
  return id === MEMBERS_CATEGORY_ID || id === MEMBERS_URL_SEGMENT;
}

/** Navigation tabs that are sub-categories only (not men/women or students). */
export function subCategories(categories: ModelCategory[]): ModelCategory[] {
  return categories.filter((c) => !isBranchCategory(c.id) && !isStudentsCategory(c.id));
}

/** Admin category dropdown: sub-categories plus Students' catalogue. */
export function modelCategoryOptions(categories: ModelCategory[]): ModelCategory[] {
  return categories.filter((c) => !isBranchCategory(c.id));
}

export function modelsDivisionLink(branch: ModelsBranch): string[] {
  return ['/models', branch];
}

export function modelsCategoryLink(branch: ModelsBranch, categoryId: string): string[] {
  return ['/models', branch, categoryId];
}

export function modelsMembersLink(): string[] {
  return ['/models', MEMBERS_URL_SEGMENT];
}

export function modelsStudentsLink(): string[] {
  return modelsMembersLink();
}

export function modelsBackLink(branch?: ModelsBranch | null): string[] {
  return branch ? modelsDivisionLink(branch) : ['/models'];
}

export function categoryNavLink(c: ModelCategory): string[] {
  if (isBranchCategory(c.id)) {
    return modelsDivisionLink(c.id as ModelsBranch);
  }
  if (isStudentsCategory(c.id)) {
    return modelsStudentsLink();
  }
  if (isMembersCategory(c.id)) {
    return modelsMembersLink();
  }
  return ['/models'];
}
