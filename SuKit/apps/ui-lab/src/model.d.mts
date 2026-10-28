import type {DataTableSort} from '@mono-ui/core';

export interface ProjectRecord {id:string;name:string;description:string;kind:string;status:'active'|'draft'|'archived';updated:string;version:string;}
export const initialRecords: ProjectRecord[];
export function validateName(name:string,records:ReadonlyArray<ProjectRecord>):string;
export function filterRecords(records:ReadonlyArray<ProjectRecord>,query?:string,status?:string,kind?:string):ProjectRecord[];
export function sortProjectRecords(records:ReadonlyArray<ProjectRecord>,sort?:DataTableSort|null):ProjectRecord[];
export function paginateProjectRecords(records:ReadonlyArray<ProjectRecord>,page?:number,pageSize?:number):{page:number;rows:ProjectRecord[]};
export function isRecord(value:unknown):value is ProjectRecord;
export function decodeRecords(raw:string|null):ProjectRecord[];
export const recordsStorageKey:'mono-records-v1';
export type RecordsLoad =
 | {status:'missing'|'ready';records:ProjectRecord[]}
 | {status:'invalid';records:ProjectRecord[];raw:string;message:string}
 | {status:'read-error';records:ProjectRecord[];message:string};
export function loadRecords(storage?:Pick<Storage,'getItem'>):RecordsLoad;
export function restoreDefaultRecords(loaded:RecordsLoad,storage?:Pick<Storage,'getItem'|'setItem'>):
 | {ok:true;records:ProjectRecord[];backupKey:string}
 | {ok:false;message:string;backupKey?:string};
export function formatLocalDate(date?:Date):string;
