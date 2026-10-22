export interface ProjectRecord {id:string;name:string;description:string;kind:string;status:'active'|'draft'|'archived';updated:string;version:string;}
export const initialRecords: ProjectRecord[];
export function validateName(name:string,records:ReadonlyArray<ProjectRecord>):string;
export function filterRecords(records:ReadonlyArray<ProjectRecord>,query?:string,status?:string,kind?:string):ProjectRecord[];
export function isRecord(value:unknown):value is ProjectRecord;
export function decodeRecords(raw:string|null):ProjectRecord[];
export function formatLocalDate(date?:Date):string;
