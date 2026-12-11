import { Component, OnInit, QueryList, ViewChildren, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ModelsService } from '../../core/models.service';
import { SubmissionsService } from '../../core/submissions.service';
import { AuthService } from '../../core/auth.service';
import { ApiService } from '../../core/api.service';
import { Booking, Model, ModelApplication, ModelCategory } from '../../core/models.types';
import { digitalsNameSlug } from '../../core/model.util';
import { isBranchCategory, modelCategoryOptions, STUDENTS_CATEGORY_ID } from '../../core/models-branch.util';
import {
  applicationToRecord,
  bookingToRecord,
  downloadAllFormsExcel,
  downloadAllFormsPdf,
  downloadFormExcel,
  downloadFormPdf,
  FormRecord,
} from '../../core/submission-export.util';
import { AdminServicesComponent } from './admin-services.component';
import { AdminCategoriesComponent } from './admin-categories.component';
import { AdminSubscribersComponent } from './admin-subscribers.component';
import { AdminSiteFormEditorComponent } from './admin-site-form-editor.component';
import { AdminCustomFormsComponent } from './admin-custom-forms.component';
import { FileUploadComponent } from '../../shared/file-upload.component';
import { CategoriesService } from '../../core/categories.service';
import { SiteFormsService } from '../../core/site-forms.service';
import { SiteFormConfig } from '../../core/models.types';
import { displayTitleFromData } from '../../core/form-field.util';
import { ToastService } from '../../shared/toast.service';
import { FormEntryValueComponent } from '../../shared/form-entry-value.component';

@Component({
  selector: 'app-admin-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, AdminServicesComponent, AdminCategoriesComponent, AdminSubscribersComponent, AdminSiteFormEditorComponent, AdminCustomFormsComponent, FileUploadComponent, FormEntryValueComponent],
  template: `
    <div class="container dash">
      <div class="dash__top">
        <div>
          <p class="eyebrow">Client Dashboard</p>
          <h1>Manage Agency</h1>
        </div>
        <button class="btn btn--ghost" (click)="logout()">Sign out</button>
      </div>

      <nav class="dash__tabs">
        <button [class.on]="tab==='models'" (click)="setTab('models')">Models ({{ mainModels.length }})</button>
        <button [class.on]="tab==='students'" (click)="setTab('students')">Students ({{ studentModels.length }})</button>
        <button [class.on]="tab==='members'" (click)="setTab('members')">Members ({{ memberModels.length }})</button>
        <button [class.on]="tab==='categories'" (click)="setTab('categories')">Categories ({{ categories.length }})</button>
        <button [class.on]="tab==='apps'" (click)="setTab('apps')">Applications ({{ apps.length }})</button>
        <button [class.on]="tab==='bookings'" (click)="setTab('bookings')">Bookings ({{ bookings.length }})</button>
        <button [class.on]="tab==='subscribers'" (click)="setTab('subscribers')">Subscribers</button>
        <button [class.on]="tab==='services'" (click)="setTab('services')">Services</button>
        <button [class.on]="tab==='forms'" (click)="setTab('forms')">Forms</button>
      </nav>

      <p class="action-feedback" *ngIf="actionMessage" [class.action-feedback--error]="actionKind === 'error'">
        {{ actionMessage }}
      </p>

      <!-- MODELS / STUDENTS / MEMBERS — each tab lists only its own profiles -->
      <section *ngIf="tab==='models' || tab==='students' || tab==='members'">
        <div class="models-head">
          <h3>{{ listTitle }} ({{ listModels.length }})</h3>
          <div class="models-head__actions">
            <button *ngIf="tab==='models'" type="button" class="btn" (click)="openAddModel()">Add a model</button>
            <button *ngIf="tab==='students'" type="button" class="btn" (click)="openAddQuick('student')">Add student</button>
            <button *ngIf="tab==='members'" type="button" class="btn" (click)="openAddQuick('member')">Add member</button>
          </div>
        </div>

        <table class="tbl" *ngIf="listModels.length; else emptyList">
          <thead>
            <tr>
              <th>Name</th><th>Division</th>
              <th *ngIf="tab==='models'">Category</th>
              <th *ngIf="tab==='models'">City</th>
              <th *ngIf="tab==='models'">Out of town</th>
              <th *ngIf="tab!=='models'">Height</th>
              <th>Published</th><th></th>
            </tr>
          </thead>
          <tbody>
            <tr *ngFor="let m of listModels">
              <td>{{ m.name }}</td>
              <td>{{ branchName(m.branch) }}</td>
              <td *ngIf="tab==='models'">{{ modelCategoryLabel(m) }}</td>
              <td *ngIf="tab==='models'">{{ m.city || '—' }}</td>
              <td *ngIf="tab==='models'">{{ m.outOfTown ? 'Yes' : '—' }}</td>
              <td *ngIf="tab!=='models'">{{ m.height ? m.height + ' cm' : '—' }}</td>
              <td>{{ m.published ? 'Yes' : 'Hidden' }}</td>
              <td class="row-actions">
                <button type="button" (click)="edit(m)">Edit</button>
                <button type="button" (click)="del(m)">Delete</button>
              </td>
            </tr>
          </tbody>
        </table>
        <ng-template #emptyList>
          <p class="hint">No {{ listTitle.toLowerCase() }} yet.</p>
        </ng-template>
      </section>

      <!-- CATEGORIES -->
      <section *ngIf="tab==='categories'">
        <app-admin-categories />
      </section>

      <!-- APPLICATIONS -->
      <section *ngIf="tab==='apps'">
        <nav class="dash__subtabs">
          <button type="button" [class.on]="appsSubTab==='list'" (click)="appsSubTab='list'">
            Applications ({{ apps.length }})
          </button>
          <button type="button" [class.on]="appsSubTab==='form'" (click)="appsSubTab='form'">
            Edit form
          </button>
        </nav>

        <app-admin-site-form-editor
          *ngIf="appsSubTab==='form'"
          formId="become-a-model"
          title="Edit Become a Model form"
          [showRules]="true"
          [allowFile]="true"
          (saved)="onApplicationFormSaved($event)"
        />

        <ng-container *ngIf="appsSubTab==='list'">
          <div class="forms-head">
            <div>
              <h3>Become a model applications ({{ apps.length }})</h3>
              <p class="muted" *ngIf="!configured">
                Applications appear here once the backend is connected.
              </p>
            </div>
            <div class="forms-head__actions" *ngIf="apps.length">
              <button type="button" class="btn btn--ghost btn--sm" (click)="exportAllAppsPdf()">Download all PDF</button>
              <button type="button" class="btn btn--ghost btn--sm" (click)="exportAllAppsExcel()">Download all Excel</button>
            </div>
          </div>
          <p class="muted" *ngIf="configured && !apps.length">No applications yet.</p>
          <div class="form-card" *ngFor="let a of apps">
            <div class="form-card__head">
              <div>
                <strong>{{ appTitle(a) }}</strong>
                <span class="form-card__meta">{{ a.createdAt || 'Just now' }}</span>
              </div>
              <div class="form-card__actions">
                <button type="button" (click)="viewApp(a)">View</button>
                <button type="button" (click)="exportAppPdf(a)">PDF</button>
                <button type="button" (click)="exportAppExcel(a)">Excel</button>
              </div>
            </div>
            <dl class="form-card__data">
              <div *ngFor="let entry of appPreview(a)">
                <dt>{{ entry.label }}</dt><dd>{{ entry.value }}</dd>
              </div>
            </dl>
          </div>
        </ng-container>
      </section>

      <!-- BOOKINGS -->
      <section *ngIf="tab==='bookings'">
        <nav class="dash__subtabs">
          <button type="button" [class.on]="bookingsSubTab==='list'" (click)="bookingsSubTab='list'">
            Enquiries ({{ bookings.length }})
          </button>
          <button type="button" [class.on]="bookingsSubTab==='form'" (click)="bookingsSubTab='form'">
            Edit form
          </button>
        </nav>

        <app-admin-site-form-editor
          *ngIf="bookingsSubTab==='form'"
          formId="book-a-model"
          title="Edit Book a Model form"
          (saved)="onBookingFormSaved($event)"
        />

        <ng-container *ngIf="bookingsSubTab==='list'">
          <div class="forms-head">
            <div>
              <h3>Model booking enquiries ({{ bookings.length }})</h3>
              <p class="muted" *ngIf="!configured">
                Booking enquiries appear here once the backend is connected.
              </p>
            </div>
            <div class="forms-head__actions" *ngIf="bookings.length">
              <button type="button" class="btn btn--ghost btn--sm" (click)="exportAllBookingsPdf()">Download all PDF</button>
              <button type="button" class="btn btn--ghost btn--sm" (click)="exportAllBookingsExcel()">Download all Excel</button>
            </div>
          </div>
          <p class="muted" *ngIf="configured && !bookings.length">No bookings yet.</p>
          <div class="form-card" *ngFor="let b of bookings">
            <div class="form-card__head">
              <div>
                <strong>{{ bookingTitle(b) }}</strong>
                <span class="form-card__meta">{{ b.createdAt || 'Just now' }}</span>
              </div>
              <div class="form-card__actions">
                <button type="button" (click)="viewBooking(b)">View</button>
                <button type="button" (click)="exportBookingPdf(b)">PDF</button>
                <button type="button" (click)="exportBookingExcel(b)">Excel</button>
              </div>
            </div>
            <dl class="form-card__data">
              <div *ngFor="let entry of bookingPreview(b)">
                <dt>{{ entry.label }}</dt><dd>{{ entry.value }}</dd>
              </div>
            </dl>
          </div>
        </ng-container>
      </section>

      <!-- SERVICES -->
      <section *ngIf="tab==='services'">
        <app-admin-services />
      </section>

      <!-- CUSTOM FORMS -->
      <section *ngIf="tab==='forms'">
        <app-admin-custom-forms />
      </section>

      <!-- SUBSCRIBERS -->
      <section *ngIf="tab==='subscribers'">
        <app-admin-subscribers />
      </section>

      <div class="form-modal-backdrop" *ngIf="viewingForm" (click)="closeFormView()">
        <div class="form-modal" role="dialog" aria-modal="true" (click)="$event.stopPropagation()">
          <div class="form-modal__head">
            <div>
              <h4>{{ viewingForm.title }}</h4>
              <p>{{ viewingForm.submittedAt || 'Just now' }}</p>
            </div>
            <button type="button" class="form-modal__close" (click)="closeFormView()" aria-label="Close">×</button>
          </div>
          <dl class="form-modal__data">
            <div *ngFor="let entry of viewingForm.entries">
              <dt>{{ entry.label }}</dt>
              <dd><app-form-entry-value [value]="entry.value" /></dd>
            </div>
          </dl>
          <div class="form-modal__actions">
            <button type="button" class="btn btn--ghost btn--sm" (click)="exportViewingPdf()">Download PDF</button>
            <button type="button" class="btn btn--ghost btn--sm" (click)="exportViewingExcel()">Download Excel</button>
            <button type="button" class="btn btn--sm" (click)="closeFormView()">Close</button>
          </div>
        </div>
      </div>

      <div class="model-modal-backdrop" *ngIf="modelModalOpen" (click)="closeModelModal()">
        <form class="model-modal" role="dialog" aria-modal="true" (ngSubmit)="save()" (click)="$event.stopPropagation()">
          <div class="model-modal__head">
            <h3>{{ modalTitle }}</h3>
            <button type="button" class="model-modal__close" (click)="closeModelModal()" aria-label="Close">×</button>
          </div>

          <p class="section-label">Profile</p>
          <div class="grid3">
            <div class="field" [class.field--invalid]="fieldErrors['name']">
              <label>Name</label>
              <input name="name" [(ngModel)]="editing.name" required />
              <p class="field-error" *ngIf="fieldErrors['name']">{{ fieldErrors['name'] }}</p>
            </div>
            <div class="field" [class.field--invalid]="fieldErrors['branch']">
              <label>Division</label>
              <select name="branch" [(ngModel)]="editing.branch" required>
                <option value="women">Women</option>
                <option value="men">Men</option>
              </select>
              <p class="field-error" *ngIf="fieldErrors['branch']">{{ fieldErrors['branch'] }}</p>
            </div>
            <div class="field" *ngIf="!memberMode" [class.field--invalid]="fieldErrors['category']">
              <label>Category</label>
              <select name="category" [(ngModel)]="editing.category">
                <option value="">Main roster</option>
                <option *ngFor="let c of modelCategories" [value]="c.id">
                  {{ c.name }}{{ c.id === 'students' ? ' (home page)' : '' }}
                </option>
              </select>
              <p class="field-error" *ngIf="fieldErrors['category']">{{ fieldErrors['category'] }}</p>
            </div>
            <ng-container *ngIf="!memberMode">
            <div class="field"><label>City</label><input name="city" [(ngModel)]="editing.city" /></div>
            <div class="field">
              <label>Profile type</label>
              <select name="modelType" [ngModel]="editing.isTwin ? 'twins' : 'single'" (ngModelChange)="setModelType($event)">
                <option value="single">Single model</option>
                <option value="twins">Twins (one profile)</option>
              </select>
            </div>
            </ng-container>
          </div>

          <!-- SINGLE MODEL measurements -->
          <ng-container *ngIf="!editing.isTwin">
            <p class="section-label">Measurements <span class="optional" *ngIf="memberMode">(optional)</span></p>
            <div class="grid3">
              <div class="field"><label>Height</label><input type="number" name="height" [(ngModel)]="editing.height" /></div>
              <div class="field"><label>Bust</label><input type="number" name="bust" [(ngModel)]="editing.bust" /></div>
              <div class="field"><label>Waist</label><input type="number" name="waist" [(ngModel)]="editing.waist" /></div>
              <div class="field"><label>Hips</label><input type="number" name="hips" [(ngModel)]="editing.hips" /></div>
              <div class="field"><label>Shoe</label><input type="number" name="shoeSize" [(ngModel)]="editing.shoeSize" /></div>
              <div class="field"><label>Hair</label><input name="hair" [(ngModel)]="editing.hair" /></div>
              <div class="field"><label>Eyes</label><input name="eyes" [(ngModel)]="editing.eyes" /></div>
              <div class="field"><label>Instagram</label><input name="ig" [(ngModel)]="editing.instagram" placeholder="@username" /></div>
            </div>
          </ng-container>

          <!-- TWINS: two sets of measurements + two Instagram accounts -->
          <ng-container *ngIf="editing.isTwin">
            <p class="section-label">Twin 1</p>
            <div class="grid3">
              <div class="field"><label>Name</label><input name="twinName1" [(ngModel)]="editing.twinName1" placeholder="First twin's name" /></div>
              <div class="field"><label>Instagram</label><input name="ig" [(ngModel)]="editing.instagram" placeholder="@username" /></div>
              <div class="field"><label>Height</label><input type="number" name="height" [(ngModel)]="editing.height" /></div>
              <div class="field"><label>Bust</label><input type="number" name="bust" [(ngModel)]="editing.bust" /></div>
              <div class="field"><label>Waist</label><input type="number" name="waist" [(ngModel)]="editing.waist" /></div>
              <div class="field"><label>Hips</label><input type="number" name="hips" [(ngModel)]="editing.hips" /></div>
              <div class="field"><label>Shoe</label><input type="number" name="shoeSize" [(ngModel)]="editing.shoeSize" /></div>
              <div class="field"><label>Hair</label><input name="hair" [(ngModel)]="editing.hair" /></div>
              <div class="field"><label>Eyes</label><input name="eyes" [(ngModel)]="editing.eyes" /></div>
            </div>

            <p class="section-label">Twin 2</p>
            <div class="grid3">
              <div class="field"><label>Name</label><input name="twinName2" [(ngModel)]="editing.twinName2" placeholder="Second twin's name" /></div>
              <div class="field"><label>Instagram</label><input name="ig2" [(ngModel)]="editing.instagram2" placeholder="@username" /></div>
              <div class="field"><label>Height</label><input type="number" name="height2" [(ngModel)]="editing.height2" /></div>
              <div class="field"><label>Bust</label><input type="number" name="bust2" [(ngModel)]="editing.bust2" /></div>
              <div class="field"><label>Waist</label><input type="number" name="waist2" [(ngModel)]="editing.waist2" /></div>
              <div class="field"><label>Hips</label><input type="number" name="hips2" [(ngModel)]="editing.hips2" /></div>
              <div class="field"><label>Shoe</label><input type="number" name="shoeSize2" [(ngModel)]="editing.shoeSize2" /></div>
              <div class="field"><label>Hair</label><input name="hair2" [(ngModel)]="editing.hair2" /></div>
              <div class="field"><label>Eyes</label><input name="eyes2" [(ngModel)]="editing.eyes2" /></div>
            </div>
          </ng-container>

          <div class="field cover-field" [class.field--invalid]="fieldErrors['coverImage']">
            <label>Cover image (main profile photo)</label>
            <app-file-upload
              #mediaUpload
              name="cover"
              [(ngModel)]="editing.coverImage"
              label="Upload cover photo"
              hint="Choose a photo from your computer or phone"
            />
            <p class="field-error" *ngIf="fieldErrors['coverImage']">{{ fieldErrors['coverImage'] }}</p>
          </div>

          <ng-container *ngIf="!memberMode">
          <div class="field">
            <label>Profile gallery images</label>
            <p class="field-hint">Shown on /{{ profileSlug }} in this order, left to right.</p>
            <app-file-upload
              #mediaUpload
              name="gallery"
              [(ngModel)]="editing.gallery"
              [multiple]="true"
              label="Upload gallery photos"
              hint="You can select multiple photos at once"
              reorderHint="Drag to set the order on the model page, or use the arrows."
            />
          </div>

          <p class="section-label">Portfolio <span class="optional">(all optional)</span></p>
          <p class="hint">
            Each model can have their own digitals page, PDF composite, introduction video, and catwalk video.
            Leave blank to hide those links on the profile.
          </p>

          <div class="field">
            <label>Digitals images</label>
            <p class="field-hint" *ngIf="editing.name">
              Digitals page URL: <strong>/{{ digitalsSlug }}digitals</strong>
            </p>
            <app-file-upload
              #mediaUpload
              name="digitals"
              [(ngModel)]="editing.digitals"
              [multiple]="true"
              label="Upload digitals"
              hint="Choose photos from your computer or phone"
              reorderHint="Drag to set the order on the digitals page, or use the arrows."
            />
          </div>

          <div class="grid2">
            <div class="field">
              <label>PDF composite</label>
              <app-file-upload
                #mediaUpload
                name="pdfUrl"
                [(ngModel)]="editing.pdfUrl"
                accept="pdf"
                label="Upload PDF"
                hint="Choose a PDF from your computer or phone"
              />
            </div>
            <div class="field">
              <label>Introduction video</label>
              <app-file-upload
                #mediaUpload
                name="introVideo"
                [(ngModel)]="editing.introVideoUrl"
                accept="video"
                label="Upload introduction video"
                hint="MP4, MOV, or WebM — up to 100 MB"
              />
            </div>
            <div class="field">
              <label>Catwalk video</label>
              <app-file-upload
                #mediaUpload
                name="catwalkVideo"
                [(ngModel)]="editing.catwalkVideoUrl"
                accept="video"
                label="Upload catwalk video"
                hint="MP4, MOV, or WebM — up to 100 MB"
              />
            </div>
          </div>
          </ng-container>

          <div class="checks">
            <label *ngIf="!memberMode"><input type="checkbox" name="oot" [(ngModel)]="editing.outOfTown" /> Out of town</label>
            <label><input type="checkbox" name="pub" [(ngModel)]="editing.published" /> Published (visible on site)</label>
            <label *ngIf="!editing.id && !memberMode">
              <input type="checkbox" name="notifySubscribers" [(ngModel)]="notifySubscribers" />
              Notify subscribers
            </label>
          </div>

          <p class="form-error form-error--actions" *ngIf="formError">{{ formError }}</p>

          <div class="editor__actions">
            <button class="btn" type="submit">{{ submitLabel }}</button>
            <button class="btn btn--ghost" type="button" (click)="closeModelModal()">Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `,
  styles: [`
    .dash { padding: 40px 28px 60px; }
    .dash__top {
      display: flex; justify-content: space-between; align-items: flex-start;
      margin-bottom: 36px;
      padding-bottom: 28px;
      border-bottom: 1px solid var(--line);
    }
    .dash__top h1 {
      font-size: clamp(32px, 5vw, 48px);
      font-weight: 100;
      letter-spacing: 0.05em;
      margin-top: 8px;
    }
    .dash__tabs {
      display: flex; gap: 0;
      border-bottom: 1px solid var(--line);
      margin-bottom: 36px;
    }
    .dash__tabs button {
      background: none; border: 0;
      padding: 14px 22px;
      cursor: pointer;
      text-transform: uppercase;
      letter-spacing: 0.18em;
      font-size: 10px;
      font-weight: 300;
      color: var(--ink-muted);
      border-bottom: 1px solid transparent;
      margin-bottom: -1px;
      transition: color 0.3s ease, border-color 0.3s ease;
    }
    .dash__tabs button.on { color: var(--accent); border-color: var(--accent); }
    .dash__tabs button:hover { color: var(--ink); }
    .dash__subtabs {
      display: flex;
      gap: 0;
      margin: -12px 0 28px;
      border-bottom: 1px solid var(--line);
    }
    .dash__subtabs button {
      background: none;
      border: 0;
      padding: 10px 18px;
      cursor: pointer;
      text-transform: uppercase;
      letter-spacing: 0.14em;
      font-size: 10px;
      font-weight: 300;
      color: var(--ink-muted);
      border-bottom: 1px solid transparent;
      margin-bottom: -1px;
      transition: color 0.3s ease, border-color 0.3s ease;
    }
    .dash__subtabs button.on { color: var(--ink); border-color: var(--ink-soft); }
    .dash__subtabs button:hover { color: var(--ink); }
    .action-feedback {
      margin: 0 0 20px;
      border: 1px solid var(--line);
      padding: 12px 14px;
      font-size: 12px;
      color: var(--ink-soft);
      background: rgba(255, 255, 255, 0.02);
    }
    .action-feedback--error {
      color: var(--error);
      border-color: rgba(255, 82, 82, 0.5);
      background: rgba(255, 82, 82, 0.08);
    }

    .models-head__actions { display: flex; gap: 10px; flex-wrap: wrap; }
    .models-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      margin-bottom: 24px;
      flex-wrap: wrap;
    }
    .models-head h3 {
      font-size: 18px;
      font-weight: 200;
      margin: 0;
    }

    .model-modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 200;
      background: rgba(0, 0, 0, 0.72);
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 32px 24px;
      overflow-y: auto;
    }
    .model-modal {
      width: min(960px, 100%);
      background: var(--black-raised);
      border: 1px solid var(--line);
      padding: 32px;
      margin: auto 0;
    }
    .model-modal__head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--line);
    }
    .model-modal__head h3 {
      font-size: 22px;
      font-weight: 100;
      letter-spacing: 0.04em;
      margin: 0;
    }
    .model-modal__close {
      background: none;
      border: 0;
      color: var(--ink-soft);
      font-size: 28px;
      line-height: 1;
      cursor: pointer;
      padding: 0 4px;
    }
    .model-modal__close:hover { color: var(--ink); }

    .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
    .grid2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 20px; margin-top: 16px; }
    .section-label {
      margin: 28px 0 16px;
      font-size: 11px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: var(--ink-muted);
      font-weight: 300;
    }
    .section-label:first-of-type { margin-top: 0; }
    .optional { font-size: 10px; letter-spacing: 0.12em; opacity: 0.7; }
    .hint {
      font-size: 13px;
      font-weight: 200;
      color: var(--ink-muted);
      margin: -8px 0 20px;
      line-height: 1.6;
    }
    .field-hint {
      font-size: 12px;
      font-weight: 200;
      color: var(--ink-muted);
      margin: 0 0 10px;
      line-height: 1.5;
    }
    .field-hint strong { color: var(--ink-soft); font-weight: 300; }
    .cover-field { margin-top: 20px; }
    .checks {
      display: flex; flex-wrap: wrap; gap: 32px;
      margin: 24px 0;
      font-size: 13px;
      font-weight: 200;
      color: var(--ink-soft);
    }
    .checks label { display: flex; gap: 8px; align-items: center; cursor: pointer; }
    .form-error--actions { margin: 0 0 16px; }
    .editor__actions { display: flex; gap: 14px; }

    .tbl { width: 100%; border-collapse: collapse; }
    .tbl th, .tbl td {
      text-align: left;
      padding: 14px 16px;
      border-bottom: 1px solid var(--line);
      font-size: 13px;
      font-weight: 200;
    }
    .tbl th {
      text-transform: uppercase;
      letter-spacing: 0.16em;
      font-size: 9px;
      font-weight: 300;
      color: var(--ink-muted);
    }
    .row-actions button {
      background: none; border: 0; cursor: pointer;
      color: var(--ink-soft);
      margin-right: 16px;
      font-size: 12px;
      letter-spacing: 0.06em;
      transition: color 0.3s ease;
    }
    .row-actions button:hover { color: var(--accent); }
    .muted { color: var(--ink-muted); font-weight: 200; }
    .forms-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 20px;
      margin-bottom: 24px;
      flex-wrap: wrap;
    }
    .forms-head h3 {
      font-size: 18px;
      font-weight: 200;
      margin: 0 0 8px;
    }
    .forms-head__actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn--sm { padding: 8px 14px; font-size: 9px; }
    .form-card {
      border: 1px solid var(--line);
      padding: 18px;
      margin-bottom: 12px;
    }
    .form-card__head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 14px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--line);
    }
    .form-card__head strong { display: block; font-size: 15px; font-weight: 300; }
    .form-card__meta {
      display: block;
      font-size: 11px;
      color: var(--ink-muted);
      margin-top: 4px;
    }
    .form-card__actions {
      display: flex;
      gap: 12px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .form-card__actions button {
      background: none;
      border: 0;
      cursor: pointer;
      color: var(--ink-soft);
      font-size: 12px;
      letter-spacing: 0.06em;
    }
    .form-card__actions button:hover { color: var(--accent); }
    .form-card__data {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 12px;
      margin: 0;
    }
    .form-card__data dt {
      font-size: 9px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--ink-muted);
      margin-bottom: 4px;
    }
    .form-card__data dd { margin: 0; font-size: 13px; color: var(--ink-soft); }
    .form-modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 200;
      background: rgba(0, 0, 0, 0.72);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .form-modal {
      width: min(640px, 100%);
      max-height: calc(100vh - 48px);
      overflow-y: auto;
      background: var(--black-raised);
      border: 1px solid var(--line);
      padding: 28px;
    }
    .form-modal__head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--line);
    }
    .form-modal__head h4 {
      margin: 0;
      font-size: 20px;
      font-weight: 200;
    }
    .form-modal__head p {
      margin: 6px 0 0;
      font-size: 12px;
      color: var(--ink-muted);
    }
    .form-modal__close {
      background: none;
      border: 0;
      color: var(--ink-soft);
      font-size: 28px;
      line-height: 1;
      cursor: pointer;
    }
    .form-modal__data {
      display: grid;
      grid-template-columns: 1fr;
      gap: 18px;
      margin: 0;
    }
    .form-modal__data dt {
      font-size: 9px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--ink-muted);
      margin-bottom: 6px;
    }
    .form-modal__data dd {
      margin: 0;
      font-size: 15px;
      color: var(--ink);
      font-weight: 300;
      word-break: break-word;
    }
    .form-modal__actions {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      margin-top: 28px;
      padding-top: 20px;
      border-top: 1px solid var(--line);
    }
    @media (max-width: 760px) {
      .grid3, .grid2 { grid-template-columns: 1fr; }
      .tbl { display: block; overflow-x: auto; }
      .dash__tabs { flex-wrap: wrap; }
    }
  `],
})
export class AdminDashboardComponent implements OnInit {
  @ViewChildren('mediaUpload') mediaUploads!: QueryList<FileUploadComponent>;

  tab: 'models' | 'students' | 'members' | 'categories' | 'apps' | 'bookings' | 'subscribers' | 'services' | 'forms' = 'models';
  appsSubTab: 'list' | 'form' = 'list';
  bookingsSubTab: 'list' | 'form' = 'list';
  models: Model[] = [];
  categories: ModelCategory[] = [];
  apps: ModelApplication[] = [];
  bookings: Booking[] = [];
  applicationForm: SiteFormConfig | null = null;
  bookingForm: SiteFormConfig | null = null;
  editing: Model = this.blank();
  notifySubscribers = true;
  configured = false;
  viewingForm: FormRecord | null = null;
  modelModalOpen = false;
  /** Which short form is open (mandatory fields + optional measurements), or null for the full model form. */
  quickKind: 'student' | 'member' | null = null;

  get memberMode(): boolean {
    return this.quickKind !== null;
  }
  formError = '';
  fieldErrors: Record<string, string> = {};
  actionMessage = '';
  actionKind: 'success' | 'error' = 'success';

  constructor(
    private modelsSvc: ModelsService,
    private categoriesSvc: CategoriesService,
    private subs: SubmissionsService,
    private siteForms: SiteFormsService,
    private auth: AuthService,
    private router: Router,
    api: ApiService,
  ) {
    this.configured = api.useApi;
  }

  async ngOnInit() {
    await this.refresh();
    await this.refreshCategories();
    this.applicationForm = await this.siteForms.get('become-a-model');
    this.bookingForm = await this.siteForms.get('book-a-model');
    this.apps = await this.subs.listApplications();
    this.bookings = await this.subs.listBookings();
  }

  async setTab(tab: typeof this.tab) {
    this.tab = tab;
    if (tab === 'models' || tab === 'students' || tab === 'members' || tab === 'categories') {
      await this.refreshCategories();
    }
  }

  private async refreshCategories() {
    this.categories = await this.categoriesSvc.listAll();
  }

  categoryName(id: string): string {
    return this.categoriesSvc.nameFor(id, this.categories);
  }

  get modelCategories(): ModelCategory[] {
    return modelCategoryOptions(this.categories);
  }

  branchName(branch: string): string {
    return branch === 'men' ? 'Men' : 'Women';
  }

  modelCategoryLabel(m: Model): string {
    if (!m.category || isBranchCategory(m.category)) return 'Main roster';
    return this.categoryName(m.category);
  }

  private blank(): Model {
    return {
      id: '', name: '', branch: 'women', category: '', outOfTown: false,
      published: true, coverImage: '', isTwin: false,
      gallery: [], digitals: [],
    };
  }

  async refresh() {
    this.models = await this.modelsSvc.listAll();
  }

  async openAddModel() {
    await this.refreshCategories();
    this.clearFormErrors();
    this.resetEditor();
    this.quickKind = null;
    this.modelModalOpen = true;
  }

  /** The "Members" category, matched by id or by name (created by the admin). */
  private get membersCategory(): ModelCategory | undefined {
    return this.categories.find(
      (c) => c.id === 'members' || c.name.trim().toLowerCase() === 'members',
    );
  }

  /** Category id for each short-form kind ('students' is built in; Members is created by the admin). */
  private quickCategoryId(kind: 'student' | 'member'): string | undefined {
    return kind === 'student' ? STUDENTS_CATEGORY_ID : this.membersCategory?.id;
  }

  private quickKindFor(m: Model): 'student' | 'member' | null {
    if (m.category === STUDENTS_CATEGORY_ID) return 'student';
    const membersId = this.membersCategory?.id;
    if (membersId && m.category === membersId) return 'member';
    return null;
  }

  async openAddQuick(kind: 'student' | 'member') {
    await this.refreshCategories();
    const categoryId = this.quickCategoryId(kind);
    if (!categoryId) {
      this.setActionMessage('Create a "Members" category in the Categories tab first.', 'error');
      return;
    }
    this.clearFormErrors();
    this.resetEditor();
    this.editing.category = categoryId;
    this.notifySubscribers = false;
    this.quickKind = kind;
    this.modelModalOpen = true;
  }

  get mainModels(): Model[] {
    return this.models.filter((m) => !this.quickKindFor(m));
  }

  get studentModels(): Model[] {
    return this.models.filter((m) => this.quickKindFor(m) === 'student');
  }

  get memberModels(): Model[] {
    return this.models.filter((m) => this.quickKindFor(m) === 'member');
  }

  get listModels(): Model[] {
    if (this.tab === 'students') return this.studentModels;
    if (this.tab === 'members') return this.memberModels;
    return this.mainModels;
  }

  get listTitle(): string {
    if (this.tab === 'students') return 'Students';
    if (this.tab === 'members') return 'Members';
    return 'Models';
  }

  private get kindNoun(): string {
    return this.quickKind ?? 'model';
  }

  get modalTitle(): string {
    return `${this.editing.id ? 'Edit' : 'Add'} ${this.kindNoun}`.replace(/^Add model$/, 'Add a model');
  }

  get submitLabel(): string {
    return this.editing.id ? 'Save changes' : `Add ${this.kindNoun}`;
  }

  async edit(m: Model) {
    await this.refreshCategories();
    this.clearFormErrors();
    this.quickKind = this.quickKindFor(m);
    const branch = m.branch ?? (m.category === 'men' ? 'men' : 'women');
    const category = !m.category || m.category === 'men' || m.category === 'women' ? '' : m.category;
    this.editing = { ...m, branch, category, digitals: m.digitals || [], gallery: m.gallery || [] };
    this.modelModalOpen = true;
  }

  closeModelModal() {
    this.modelModalOpen = false;
    this.quickKind = null;
    this.clearFormErrors();
    this.resetEditor();
  }

  resetEditor() {
    this.editing = this.blank();
    this.notifySubscribers = true;
  }

  private clearFormErrors() {
    this.formError = '';
    this.fieldErrors = {};
  }

  get digitalsSlug(): string {
    return this.editing.name ? digitalsNameSlug(this.editing.name) : '';
  }

  get profileSlug(): string {
    if (this.editing.id) return this.editing.id;
    return this.editing.name ? this.categoriesSvc.slugFromName(this.editing.name) : 'model-name';
  }

  setModelType(value: string) {
    this.editing.isTwin = value === 'twins';
  }

  private validateModel(): boolean {
    this.fieldErrors = {};
    const missing: string[] = [];

    if (!this.editing.name?.trim()) {
      this.fieldErrors['name'] = 'Name is required.';
      missing.push('Name');
    }
    if (!this.editing.branch) {
      this.fieldErrors['branch'] = 'Division is required.';
      missing.push('Division');
    }
    if (!this.editing.coverImage) {
      this.fieldErrors['coverImage'] = 'Cover image is required.';
      missing.push('Cover image');
    }

    if (missing.length) {
      this.formError = `Please fill in the missing fields: ${missing.join(', ')}.`;
      return false;
    }

    this.formError = '';
    return true;
  }

  async save() {
    if (!this.validateModel()) return;

    if (this.anyMediaUploading()) {
      this.formError = 'Please wait for uploads to finish, then save again.';
      return;
    }

    // Optional media (PDF/video/gallery/digitals) must not block add/update.
    // Clear upload UI errors and drop non-persisted refs; keep what succeeded.
    const skippedMedia = this.prepareMediaForSave();

    this.editing.gallery = this.editing.gallery || [];
    this.editing.digitals = this.editing.digitals || [];
    if (!this.editing.category || isBranchCategory(this.editing.category)) {
      this.editing.category = '';
    }
    if (!this.editing.isTwin) {
      this.editing.isTwin = false;
      this.editing.twinName1 = undefined;
      this.editing.twinName2 = undefined;
      this.editing.instagram2 = undefined;
      this.editing.height2 = undefined;
      this.editing.bust2 = undefined;
      this.editing.waist2 = undefined;
      this.editing.hips2 = undefined;
      this.editing.shoeSize2 = undefined;
      this.editing.hair2 = undefined;
      this.editing.eyes2 = undefined;
    }
    if (!this.editing.pdfUrl?.trim()) this.editing.pdfUrl = undefined;
    if (!this.editing.introVideoUrl?.trim()) this.editing.introVideoUrl = undefined;
    if (!this.editing.catwalkVideoUrl?.trim()) this.editing.catwalkVideoUrl = undefined;

    // Cover is required; a failed/cleared cover still blocks save.
    if (!this.editing.coverImage?.trim()) {
      this.fieldErrors['coverImage'] = 'Cover image is required.';
      this.formError = 'Please fill in the missing fields: Cover image.';
      return;
    }

    const isEdit = !!this.editing.id;
    const noun = this.kindNoun;
    const actionLabel = isEdit ? `save changes to this ${noun}` : `add this ${noun}`;
    if (!confirm(`Are you sure you want to ${actionLabel}?`)) return;

    try {
      if (isEdit) {
        await this.modelsSvc.update(this.editing);
      } else {
        const id = this.categoriesSvc.slugFromName(this.editing.name);
        if (!id) {
          this.fieldErrors['name'] = 'Please enter a valid name.';
          this.formError = 'Please enter a valid name.';
          this.setActionMessage(this.formError, 'error');
          return;
        }
        if (this.models.some((m) => m.id === id)) {
          this.fieldErrors['name'] = 'A model with this name already exists.';
          this.formError = 'A model with this name already exists. Please choose a different name.';
          this.setActionMessage(this.formError, 'error');
          return;
        }
        this.editing.id = id;
        if (!this.editing.gallery?.length) this.editing.gallery = [];
        try {
          await this.modelsSvc.create(this.editing, { notifySubscribers: this.notifySubscribers });
        } catch (createErr) {
          // Keep the modal in "add" mode if create failed after assigning an id.
          this.editing.id = '';
          throw createErr;
        }
      }
      this.closeModelModal();
      await this.refresh();
      const nounCap = noun.charAt(0).toUpperCase() + noun.slice(1);
      const base = `${nounCap} ${isEdit ? 'updated' : 'added'} successfully.`;
      const note = skippedMedia.length
        ? ` Skipped failed media: ${skippedMedia.join(', ')}.`
        : '';
      this.setActionMessage(base + note);
    } catch (err: unknown) {
      const detail = this.getErrorMessage(err);
      this.formError = detail;
      this.setActionMessage(detail, 'error');
      if (/already exists/i.test(detail)) {
        this.fieldErrors['name'] = 'A model with this name already exists.';
      }
    }
  }

  private anyMediaUploading(): boolean {
    return (this.mediaUploads || []).some((u) => u.uploading);
  }

  /**
   * Ignore failed optional uploads so add/update still goes through.
   * Clears upload error banners and strips blob/data leftovers.
   */
  private prepareMediaForSave(): string[] {
    const skipped: string[] = [];

    for (const upload of this.mediaUploads || []) {
      if (!upload.error) continue;
      if (upload.accept === 'pdf') skipped.push('PDF');
      else if (upload.accept === 'video') skipped.push('video');
      else if (upload.multiple) skipped.push('image(s)');
      else if (!this.editing.coverImage) skipped.push('cover image');
      else skipped.push('image');
    }

    const keepRef = (ref: string | undefined | null): string | undefined => {
      const s = (ref || '').trim();
      if (!s) return undefined;
      if (s.startsWith('blob:') || s.startsWith('data:')) return undefined;
      return s;
    };

    this.editing.gallery = (this.editing.gallery || [])
      .map((u) => keepRef(u))
      .filter((u): u is string => !!u);
    this.editing.digitals = (this.editing.digitals || [])
      .map((u) => keepRef(u))
      .filter((u): u is string => !!u);

    this.editing.coverImage = keepRef(this.editing.coverImage) || '';
    this.editing.pdfUrl = keepRef(this.editing.pdfUrl);
    this.editing.introVideoUrl = keepRef(this.editing.introVideoUrl);
    this.editing.catwalkVideoUrl = keepRef(this.editing.catwalkVideoUrl);

    for (const upload of this.mediaUploads || []) {
      upload.clearError();
    }

    return [...new Set(skipped)];
  }

  async del(m: Model) {
    if (!confirm(`Are you sure you want to delete "${m.name}"?`)) return;
    try {
      await this.modelsSvc.remove(m.id);
      await this.refresh();
      this.setActionMessage('Model deleted successfully.');
    } catch (err: unknown) {
      this.setActionMessage(`Could not delete model. ${this.getErrorMessage(err)}`, 'error');
    }
  }

  viewApp(app: ModelApplication) {
    this.viewingForm = applicationToRecord(app, this.applicationForm?.formFields);
  }

  viewBooking(booking: Booking) {
    this.viewingForm = bookingToRecord(booking, this.bookingForm?.formFields);
  }

  closeFormView() {
    this.viewingForm = null;
  }

  exportViewingPdf() {
    if (this.viewingForm) downloadFormPdf(this.viewingForm);
  }

  exportViewingExcel() {
    if (this.viewingForm) downloadFormExcel(this.viewingForm);
  }

  exportAppPdf(app: ModelApplication) {
    downloadFormPdf(applicationToRecord(app, this.applicationForm?.formFields));
  }

  exportAppExcel(app: ModelApplication) {
    downloadFormExcel(applicationToRecord(app, this.applicationForm?.formFields));
  }

  exportBookingPdf(booking: Booking) {
    downloadFormPdf(bookingToRecord(booking, this.bookingForm?.formFields));
  }

  exportBookingExcel(booking: Booking) {
    downloadFormExcel(bookingToRecord(booking, this.bookingForm?.formFields));
  }

  exportAllAppsPdf() {
    downloadAllFormsPdf(
      this.apps.map((app) => applicationToRecord(app, this.applicationForm?.formFields)),
      'model-applications-all',
    );
  }

  exportAllAppsExcel() {
    downloadAllFormsExcel(
      this.apps.map((app) => applicationToRecord(app, this.applicationForm?.formFields)),
      'model-applications-all',
    );
  }

  exportAllBookingsPdf() {
    downloadAllFormsPdf(
      this.bookings.map((booking) => bookingToRecord(booking, this.bookingForm?.formFields)),
      'model-bookings-all',
    );
  }

  exportAllBookingsExcel() {
    downloadAllFormsExcel(
      this.bookings.map((booking) => bookingToRecord(booking, this.bookingForm?.formFields)),
      'model-bookings-all',
    );
  }

  onApplicationFormSaved(config: SiteFormConfig) {
    this.applicationForm = config;
  }

  onBookingFormSaved(config: SiteFormConfig) {
    this.bookingForm = config;
  }

  appTitle(app: ModelApplication): string {
    const data = { ...(app.data || {}) };
    if (app.firstName) data.firstName = data.firstName || app.firstName;
    if (app.lastName) data.lastName = data.lastName || app.lastName;
    return displayTitleFromData(data, 'Model Application');
  }

  bookingTitle(booking: Booking): string {
    const data = { ...(booking.data || {}) };
    if (booking.clientName) data.clientName = data.clientName || booking.clientName;
    return displayTitleFromData(data, 'Model Booking');
  }

  appPreview(app: ModelApplication) {
    return applicationToRecord(app, this.applicationForm?.formFields).entries.slice(0, 4);
  }

  bookingPreview(booking: Booking) {
    return bookingToRecord(booking, this.bookingForm?.formFields).entries.slice(0, 4);
  }

  async logout() {
    await this.auth.signOut();
    this.router.navigate(['/']);
  }

  private toast = inject(ToastService);

  private setActionMessage(message: string, kind: 'success' | 'error' = 'success') {
    this.actionMessage = message;
    this.actionKind = kind;
    this.toast.show(message, kind);
  }

  private getErrorMessage(err: unknown): string {
    let raw = '';
    if (err instanceof HttpErrorResponse) {
      const payload = err.error;
      if (typeof payload === 'string' && payload.trim()) raw = payload.trim();
      else if (payload && typeof payload === 'object') {
        const msg = (payload as { error?: unknown; message?: unknown }).error
          ?? (payload as { error?: unknown; message?: unknown }).message;
        if (typeof msg === 'string' && msg.trim()) raw = msg.trim();
      }
      if (!raw && typeof err.message === 'string' && err.message.trim()) raw = err.message.trim();
    } else if (err instanceof Error && err.message.trim()) {
      raw = err.message.trim();
    }

    return this.friendlyAdminError(raw) || 'Something went wrong. Please try again.';
  }

  /** Map technical / DB errors to copy the admin can act on. */
  private friendlyAdminError(message: string): string {
    const msg = (message || '').trim();
    if (!msg) return '';
    if (
      /duplicate key/i.test(msg)
      || /unique constraint/i.test(msg)
      || /models_pkey/i.test(msg)
      || /already exists/i.test(msg)
    ) {
      return 'A model with this name already exists. Please choose a different name.';
    }
    if (/violates foreign key/i.test(msg)) {
      return 'This record is linked to other data and cannot be changed that way.';
    }
    if (/not null/i.test(msg) && /violates/i.test(msg)) {
      return 'A required field is missing.';
    }
    return msg;
  }

}
