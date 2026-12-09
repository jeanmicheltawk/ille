import { ModelCategory, ModelsBranch } from './models.types';

export const MODELS_BRANCH_KEY = 'ille_models_branch';

/** Reserved home-page catalogue; models keep men/women branch but use this category. */
export const STUDENTS_CATEGORY_ID = 'students';

export const STUDENTS_CATEGORY_NAME = "Students' catalogue";

/** Members: one page at /models/members with men and women mixed (each keeps its branch). */
export const MEMBERS_CATEGORY_ID = 'members';

export const MEMBERS_CATEGORY_NAME = 'Members';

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

export function isMembersCategory(id: string | null | undefined): boolean {
  return id === MEMBERS_CATEGORY_ID;
}

/** Categories that have their own mixed (men + women) page instead of living under a division. */
export function isMixedCategory(id: string | null | undefined): boolean {
  return isStudentsCategory(id) || isMembersCategory(id);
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

export function modelsStudentsLink(): string[] {
  return ['/models', STUDENTS_CATEGORY_ID];
}

export function modelsMembersLink(): string[] {
  return ['/models', MEMBERS_CATEGORY_ID];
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
