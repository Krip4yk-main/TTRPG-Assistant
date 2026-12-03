import { Pipe, type PipeTransform } from '@angular/core';
import { systemSearchText } from './text-match';

/** `data-search` пункту системи: код і інші назви («шалені світи» для Savage Worlds). */
@Pipe({ name: 'systemSearch' })
export class SystemSearchPipe implements PipeTransform {
  transform(slug: string | null | undefined): string {
    return slug ? systemSearchText(slug) : '';
  }
}
