export interface SeguimientoActivityGroup {
  id: string;
  label: string;
  headerBg: string; // Sober institutional healthcare color
  colStart: number;
  colEnd: number;
}

export interface SeguimientoActivityColumn {
  col: number; // Exact Excel column index (8..55) in Seguimiento Nominal Adulto 2026.xlsx
  key: string;
  groupId: string;
  label: string;
  shortLabel: string;
  widthClass: string;
  isValueCol?: boolean; // Numeric / categorical reading rather than just date/completion check
  fallbackKeywords?: string[];
}

export const SEGUIMIENTO_ACTIVITY_GROUPS: SeguimientoActivityGroup[] = [
  { id: 'pai', label: 'PAI', headerBg: '#8C6526', colStart: 8, colEnd: 9 },
  { id: 'val_clinica', label: 'VALORACIÓN CLÍNICA', headerBg: '#2E6F65', colStart: 10, colEnd: 16 },
  { id: 'eval_nutricional', label: 'EVALUACIÓN NUTRICIONAL', headerBg: '#A66838', colStart: 17, colEnd: 20 },
  { id: 'salud_bucal', label: 'SALUD BUCAL', headerBg: '#335C81', colStart: 21, colEnd: 27 },
  { id: 'salud_mental', label: 'SALUD MENTAL', headerBg: '#9A7228', colStart: 28, colEnd: 31 },
  { id: 'eval_ocular', label: 'EVALUACIÓN OCULAR', headerBg: '#52657A', colStart: 32, colEnd: 35 },
  { id: 'plan_familiar', label: 'PLANIFICACIÓN FAMILIAR', headerBg: '#2F5E41', colStart: 36, colEnd: 40 },
  { id: 'cancer', label: 'CÁNCER', headerBg: '#A64B2A', colStart: 41, colEnd: 47 },
  { id: 'vih', label: 'VIH', headerBg: '#8B2626', colStart: 48, colEnd: 50 },
  { id: 'tbc', label: 'TBC', headerBg: '#243447', colStart: 51, colEnd: 53 },
  { id: 'sesiones', label: 'SESIONES', headerBg: '#0B5A53', colStart: 54, colEnd: 55 },
];

export const SEGUIMIENTO_ACTIVITY_COLUMNS: SeguimientoActivityColumn[] = [
  // PAI (8–9)
  { col: 8, key: 'pai_ini', groupId: 'pai', label: 'PAI Iniciado', shortLabel: 'PAI Iniciado', widthClass: 'w-[100px] min-w-[100px]' },
  { col: 9, key: 'pai_eje', groupId: 'pai', label: 'PAI Ejecutado', shortLabel: 'PAI Ejecutado', widthClass: 'w-[104px] min-w-[104px]' },

  // VALORACIÓN CLÍNICA (10–16)
  { col: 10, key: 'val_clin', groupId: 'val_clinica', label: 'Valoración Clínica', shortLabel: 'Valoración Clínica', widthClass: 'w-[104px] min-w-[104px]', fallbackKeywords: ['valoración clínica', 'valoracion clinica'] },
  { col: 11, key: 'exa_lab', groupId: 'val_clinica', label: 'Examen de Laboratorio', shortLabel: 'Ex. Laboratorio', widthClass: 'w-[100px] min-w-[100px]', fallbackKeywords: ['laboratorio'] },
  { col: 12, key: 'fac_rie', groupId: 'val_clinica', label: 'Factor de Riesgo (Fecha)', shortLabel: 'Factor de Riesgo', widthClass: 'w-[104px] min-w-[104px]' },
  { col: 13, key: 'pres_art', groupId: 'val_clinica', label: 'Presión Arterial (Fecha)', shortLabel: 'Presión Arterial', widthClass: 'w-[102px] min-w-[102px]', fallbackKeywords: ['presión arterial', 'presion arterial'] },
  { col: 14, key: 'val_sis', groupId: 'val_clinica', label: 'Valor Sistólico', shortLabel: 'Valor Sistólico', widthClass: 'w-[96px] min-w-[96px]', isValueCol: true },
  { col: 15, key: 'val_dia', groupId: 'val_clinica', label: 'Valor Diastólico', shortLabel: 'Valor Diastólico', widthClass: 'w-[98px] min-w-[98px]', isValueCol: true },
  { col: 16, key: 'cons_evs', groupId: 'val_clinica', label: 'Consejería en Estilo de Vida Saludable', shortLabel: 'Consejería EVS', widthClass: 'w-[112px] min-w-[112px]', fallbackKeywords: ['consejería evs', 'consejeria evs', 'evs'] },

  // EVALUACIÓN NUTRICIONAL (17–20)
  { col: 17, key: 'eval_nut', groupId: 'eval_nutricional', label: 'Evaluación Nutricional (Fecha)', shortLabel: 'Eval. Nutricional', widthClass: 'w-[104px] min-w-[104px]', fallbackKeywords: ['nutricional'] },
  { col: 18, key: 'nut_rie', groupId: 'eval_nutricional', label: 'Riesgo Nutricional', shortLabel: 'Riesgo', widthClass: 'w-[92px] min-w-[92px]', isValueCol: true },
  { col: 19, key: 'imc', groupId: 'eval_nutricional', label: 'Índice de Masa Corporal (Fecha)', shortLabel: 'IMC (Fecha)', widthClass: 'w-[94px] min-w-[94px]' },
  { col: 20, key: 'cons_alim', groupId: 'eval_nutricional', label: 'Consejería en Alimentación Saludable', shortLabel: 'Cons. Alimentación', widthClass: 'w-[118px] min-w-[118px]' },

  // SALUD BUCAL (21–27)
  { col: 21, key: 'eval_oral', groupId: 'salud_bucal', label: 'Evaluación Oral', shortLabel: 'Evaluación Oral', widthClass: 'w-[102px] min-w-[102px]', fallbackKeywords: ['bucal', 'oral'] },
  { col: 22, key: 'hig_oral_1', groupId: 'salud_bucal', label: 'Higiene Oral 1', shortLabel: 'Higiene Oral 1', widthClass: 'w-[98px] min-w-[98px]' },
  { col: 23, key: 'hig_oral_2', groupId: 'salud_bucal', label: 'Higiene Oral 2', shortLabel: 'Higiene Oral 2', widthClass: 'w-[98px] min-w-[98px]' },
  { col: 24, key: 'ase_nut_1', groupId: 'salud_bucal', label: 'Asesoría Nutricional 1', shortLabel: 'Ases. Nutric. 1', widthClass: 'w-[102px] min-w-[102px]' },
  { col: 25, key: 'ase_nut_2', groupId: 'salud_bucal', label: 'Asesoría Nutricional 2', shortLabel: 'Ases. Nutric. 2', widthClass: 'w-[102px] min-w-[102px]' },
  { col: 26, key: 'prof_dent_1', groupId: 'salud_bucal', label: 'Profilaxis Dental 1', shortLabel: 'Profilaxis 1', widthClass: 'w-[96px] min-w-[96px]' },
  { col: 27, key: 'prof_dent_2', groupId: 'salud_bucal', label: 'Profilaxis Dental 2', shortLabel: 'Profilaxis 2', widthClass: 'w-[96px] min-w-[96px]' },

  // SALUD MENTAL (28–31)
  { col: 28, key: 'cons_sm', groupId: 'salud_mental', label: 'Consejería en Salud Mental', shortLabel: 'Cons. S. Mental', widthClass: 'w-[106px] min-w-[106px]', fallbackKeywords: ['salud mental'] },
  { col: 29, key: 'tam_vif', groupId: 'salud_mental', label: 'Tamizaje VIF', shortLabel: 'Tamizaje VIF', widthClass: 'w-[96px] min-w-[96px]', fallbackKeywords: ['vif'] },
  { col: 30, key: 'tam_ad', groupId: 'salud_mental', label: 'Tamizaje en Alcohol y Drogas', shortLabel: 'Alcohol y Drogas', widthClass: 'w-[110px] min-w-[110px]', fallbackKeywords: ['alcohol', 'drogas'] },
  { col: 31, key: 'tam_td', groupId: 'salud_mental', label: 'Tamizaje en Trastornos Depresivos', shortLabel: 'Trast. Depresivos', widthClass: 'w-[112px] min-w-[112px]', fallbackKeywords: ['depresión', 'depresion'] },

  // EVALUACIÓN OCULAR (32–35)
  { col: 32, key: 'ag_visual', groupId: 'eval_ocular', label: 'Agudeza Visual', shortLabel: 'Agudeza Visual', widthClass: 'w-[100px] min-w-[100px]', fallbackKeywords: ['ocular', 'visual'] },
  { col: 33, key: 'ojo_der', groupId: 'eval_ocular', label: 'Valor de Ojo Derecho', shortLabel: 'Ojo Derecho', widthClass: 'w-[96px] min-w-[96px]', isValueCol: true },
  { col: 34, key: 'ojo_izq', groupId: 'eval_ocular', label: 'Valor de Ojo Izquierdo', shortLabel: 'Ojo Izquierdo', widthClass: 'w-[98px] min-w-[98px]', isValueCol: true },
  { col: 35, key: 'cons_ocu', groupId: 'eval_ocular', label: 'Consejería en Salud Ocular', shortLabel: 'Cons. S. Ocular', widthClass: 'w-[106px] min-w-[106px]' },

  // PLANIFICACIÓN FAMILIAR (36–40)
  { col: 36, key: 'cons_ssr', groupId: 'plan_familiar', label: 'Consejería en Salud Sexual y Reproductiva', shortLabel: 'Cons. SSR', widthClass: 'w-[98px] min-w-[98px]' },
  { col: 37, key: 'at_pf', groupId: 'plan_familiar', label: 'Atención en Planificación Familiar', shortLabel: 'Atención PF', widthClass: 'w-[98px] min-w-[98px]' },
  { col: 38, key: 'met_anti', groupId: 'plan_familiar', label: 'Código / Método Anticonceptivo', shortLabel: 'Mét. Anticoncept.', widthClass: 'w-[114px] min-w-[114px]', isValueCol: true },
  { col: 39, key: 'rie_rep', groupId: 'plan_familiar', label: 'Riesgo Reproductivo (Fecha)', shortLabel: 'Riesgo Reprod.', widthClass: 'w-[104px] min-w-[104px]' },
  { col: 40, key: 'cons_pf', groupId: 'plan_familiar', label: 'Consejería en Planificación Familiar', shortLabel: 'Consejería PF', widthClass: 'w-[104px] min-w-[104px]' },

  // CÁNCER (41–47)
  { col: 41, key: 'vph', groupId: 'cancer', label: 'Tamizaje VPH', shortLabel: 'VPH', widthClass: 'w-[84px] min-w-[84px]' },
  { col: 42, key: 'ivaa', groupId: 'cancer', label: 'Tamizaje IVAA', shortLabel: 'IVAA', widthClass: 'w-[84px] min-w-[84px]' },
  { col: 43, key: 'pap', groupId: 'cancer', label: 'Tamizaje PAP', shortLabel: 'PAP', widthClass: 'w-[84px] min-w-[84px]' },
  { col: 44, key: 'mama', groupId: 'cancer', label: 'Tamizaje Mama', shortLabel: 'Mama', widthClass: 'w-[84px] min-w-[84px]' },
  { col: 45, key: 'prostata', groupId: 'cancer', label: 'Tamizaje Próstata', shortLabel: 'Próstata', widthClass: 'w-[88px] min-w-[88px]' },
  { col: 46, key: 'colon', groupId: 'cancer', label: 'Tamizaje Colon y Recto', shortLabel: 'Colon y Recto', widthClass: 'w-[98px] min-w-[98px]' },
  { col: 47, key: 'piel', groupId: 'cancer', label: 'Tamizaje Piel', shortLabel: 'Piel', widthClass: 'w-[84px] min-w-[84px]' },

  // VIH (48–50)
  { col: 48, key: 'cons_pre', groupId: 'vih', label: 'Consejería Pre Test VIH', shortLabel: 'Cons. Pre Test', widthClass: 'w-[102px] min-w-[102px]' },
  { col: 49, key: 'tam_vih', groupId: 'vih', label: 'Tamizaje VIH / Sífilis', shortLabel: 'Tam. VIH/Sífilis', widthClass: 'w-[108px] min-w-[108px]', fallbackKeywords: ['vih', 'sífilis', 'sifilis'] },
  { col: 50, key: 'cons_vih', groupId: 'vih', label: 'Consejería VIH', shortLabel: 'Consejería VIH', widthClass: 'w-[102px] min-w-[102px]' },

  // TBC (51–53)
  { col: 51, key: 'sint_resp', groupId: 'tbc', label: 'Sintomático Respiratorio', shortLabel: 'Sint. Respirat.', widthClass: 'w-[104px] min-w-[104px]' },
  { col: 52, key: 'tbc_m1', groupId: 'tbc', label: '1ra muestra TBC', shortLabel: '1ra muestra', widthClass: 'w-[94px] min-w-[94px]' },
  { col: 53, key: 'tbc_m2', groupId: 'tbc', label: '2da muestra TBC', shortLabel: '2da muestra', widthClass: 'w-[94px] min-w-[94px]' },

  // SESIONES (54–55)
  { col: 54, key: 'ses_demo', groupId: 'sesiones', label: 'Sesiones Demostrativas', shortLabel: 'Demostrativas', widthClass: 'w-[104px] min-w-[104px]' },
  { col: 55, key: 'ses_edu', groupId: 'sesiones', label: 'Sesiones Educativas', shortLabel: 'Educativas', widthClass: 'w-[98px] min-w-[98px]' },
];
