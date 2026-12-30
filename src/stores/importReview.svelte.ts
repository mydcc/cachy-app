/*
 * Copyright (C) 2026 MYDCT
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import type { ImportChoices } from "../services/csvImportReview";

interface ImportSession {
  text: string;
  options: { cache?: Map<string, unknown> };
  resolve: (choices: ImportChoices | null) => void;
}

/** The import waiting for the trader's answer in the review dialog. */
class ImportReviewState {
  session = $state.raw<ImportSession | null>(null);

  /** Resolves with the choices made, or null for a cancel. */
  ask(text: string, options: ImportSession["options"]): Promise<ImportChoices | null> {
    // One review at a time: a second file reads as cancelled.
    if (this.session) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.session = { text, options, resolve };
    });
  }

  finish(choices: ImportChoices | null) {
    const session = this.session;
    this.session = null;
    session?.resolve(choices);
  }
}

export const importReview = new ImportReviewState();
