export const GAS_URL_KEY = 'chip_gas_url_v1';
export const LAST_SYNC_KEY = 'chip_last_sync_v1';
export const TIMING_MODULE_KEY = 'chip_timing_enabled_v1';
export const CHECKPOINT_MODULE_KEY = 'chip_checkpoint_enabled_v1';
export const DEVICE_ID_KEY = 'chip_device_id_v1';
export const RUNNERS_CACHE_KEY = 'chip_runners_cache_v2';
export const CONFIG_CACHE_KEY = 'chip_config_cache_v2';
export const OFFLINE_QUEUE_KEY = 'chip_offline_queue_v1';
export const LOGO_KEY = 'chip_logo_base64_v1';
export const DATA_REV_KEY = 'chip_data_rev_v3';
export const SOUND_ENABLED_KEY = 'chip_sound_enabled_v1';
export const ACTIVE_RACE_ID_KEY = 'chip_active_race_id_v1';
export const RACES_LIST_KEY = 'chip_races_list_v1';
export const DEFAULT_RACE_ID = 'default';

export const POLL_INTERVAL_MS = 8000;
export const PANAMA_TIME_ZONE = 'America/Panama';
export const MIN_ARRIVAL_ELAPSED_MS = 3000;
export const MAX_RENDER_UNFILTERED = 60;
export const MAX_QUICK_LOG_ITEMS = 80;

export const COLUMN_ALIASES = {
  bib: ['bib', 'dorsal', 'numero', 'número', 'num', 'bib_number'],
  item: ['item', 'prueba', 'distancia', 'distance'],
  name: ['name', 'nombre', 'nombres', 'first_name'],
  surname: ['surname', 'apellido', 'apellidos', 'last_name'],
  gender: ['gender', 'genero', 'género', 'sexo'],
  epc: ['epc', 'chip', 'chip_id', 'tag'],
  country: ['country', 'pais', 'país'],
  city: ['city', 'ciudad'],
  id_card: ['id_card', 'cedula', 'cédula', 'dni', 'documento'],
  birthday: ['birthday', 'fecha_nacimiento', 'nacimiento'],
  age: ['age', 'edad'],
  age_group: ['age_group', 'categoria', 'categoría', 'grupo_edad'],
  age_group_2: ['age_group_2', 'categoria2', 'categoría_2'],
  phone: ['phone', 'telefono', 'teléfono', 'celular'],
  email: ['email', 'correo', 'e-mail'],
  team: ['team', 'equipo', 'club'],
  team_index: ['team_index'],
  type: ['type', 'tipo'],
  area: ['area', 'área', 'zona']
};
