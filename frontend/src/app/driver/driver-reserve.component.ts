import { Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { api } from '../../../js/api.js';
import { assertCurrentSession, isCurrentSession, sessionRevision } from '../../../js/session.js';
import { formatMoney, toLocalIsoString } from '../../../js/ui/formatters.js';
import { VEHICLE_TYPE } from '../../../js/ui/labels.js';
import { showErrorToast, showToast } from '../../../js/ui/toast.js';
import { navigate, ROUTES } from '../../../js/router.js';

type Place = { id: string; numero: string; statut: string };
type VehicleType = keyof typeof VEHICLE_TYPE;
const vehicleTypes = Object.keys(VEHICLE_TYPE) as VehicleType[];
type BookingPayload = { placeId: string; typeVehicule: string; debutPrevu: string; finPrevue: string };
let bookingAttempt: { fingerprint: string; key: string } | null = null;

function defaultStart(): string {
  const now = new Date();
  return toLocalIsoString(new Date(Math.ceil((now.getTime() + 60_000) / 900_000) * 900_000));
}

@Component({
  selector: 'parking-driver-reserve',
  standalone: true,
  imports: [FormsModule],
  host: { class: 'block' },
  template: `
    <main class="app-shell space-y-6 py-6 sm:py-8">
      <header class="relative isolate overflow-hidden rounded-[1.75rem] bg-[#101d2c] px-6 py-7 text-white shadow-xl shadow-slate-900/10 sm:px-9 sm:py-9">
        <span class="absolute -right-20 -top-32 -z-10 size-80 rounded-full border-[42px] border-white/[0.04]" aria-hidden="true"></span><span class="absolute -bottom-28 right-24 -z-10 size-56 rounded-full bg-[#c5f277]/[0.08] blur-2xl" aria-hidden="true"></span>
        <div class="flex flex-col gap-7 lg:flex-row lg:items-end lg:justify-between"><div class="max-w-2xl"><p class="mb-3 flex items-center gap-2 text-[0.68rem] font-bold tracking-[0.18em] text-[#c5f277]"><span class="size-2 rounded-full bg-[#c5f277]"></span> PARKING INTELLIGENT <span class="text-white/35">/</span> ESPACE CONDUCTEUR</p><h1 class="mb-3 mt-0 max-w-xl text-4xl font-bold leading-[1.05] tracking-[-0.04em] text-white sm:text-5xl">Votre place.<br><span class="text-[#c5f277]">À votre heure.</span></h1><p class="m-0 max-w-lg text-sm leading-6 text-slate-300 sm:text-base">Planifiez votre arrivée, choisissez votre emplacement et confirmez en quelques secondes.</p></div><div class="flex shrink-0 items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.06] p-3 pr-5 backdrop-blur"><span class="grid size-11 place-items-center rounded-xl bg-[#c5f277] text-lg font-black text-[#101d2c]">01</span><span><strong class="block text-sm text-white">Réservation rapide</strong><small class="text-xs text-slate-300">Paiement simulé sécurisé</small></span></div></div>
        <div class="mt-8 grid max-w-xl grid-cols-3 border-t border-white/10 pt-4 text-[0.65rem] font-semibold tracking-wide sm:text-xs"><span class="text-[#c5f277]">01 <span class="ml-1 text-white">Choisir un créneau</span></span><span class="text-white/35">02 <span class="ml-1">Choisir une place</span></span><span class="text-white/35">03 <span class="ml-1">Confirmer</span></span></div>
      </header>
      <div class="grid items-start gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(28rem,0.75fr)]">
        <section class="min-w-0 rounded-[1.5rem] border border-[#263649] bg-[#172638] p-4 text-white shadow-xl shadow-slate-900/10 sm:p-6" aria-label="Plan de réservation">
          <div class="mb-5 flex flex-wrap items-center justify-between gap-3"><div><p class="m-0 text-[0.62rem] font-bold tracking-[0.18em] text-[#c5f277]">PLAN INTERACTIF <span class="text-white/35">/ NIVEAU 01</span></p><h2 class="mb-0 mt-1 text-xl font-bold tracking-tight text-white">Choisissez votre emplacement</h2><p class="mb-0 mt-1 text-xs text-slate-300" role="status">{{ placesMessage }}</p></div><button class="min-h-9 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-50" type="button" [disabled]="placesLoading" (click)="loadPlaces()">{{ placesLoading ? 'Actualisation…' : '↻ Actualiser' }}</button></div>
          @if (placesError) { <div class="rounded-lg border border-rose-300/30 bg-rose-950/40 p-3 text-sm text-rose-100" role="alert">{{ placesError }}</div> }
          @if (places.length === 0 && !placesLoading && !placesError) { <div class="rounded-xl border border-dashed border-white/20 p-8 text-center text-sm text-slate-300">Aucune place n’est configurée pour le moment.</div> }
          @if (selectedPlace; as place) {
            <div class="booking-shortcut z-20 mb-3 flex-wrap items-center justify-between gap-2 rounded-xl border border-white/15 bg-[#101d2c] p-2 pl-3">
              <span class="text-sm font-semibold text-white">Place {{ place.numero }}</span>
              <button class="min-h-11 rounded-lg bg-[#c5f277] px-3 text-sm font-bold text-[#101d2c] hover:bg-[#d2fa8d]" type="button" (click)="showBooking(bookingPanel, bookingTitle)">Voir le récapitulatif</button>
            </div>
          }
          <div class="grid grid-cols-2 gap-2.5 rounded-2xl border border-white/[0.06] bg-[#101d2c] p-3 sm:grid-cols-3 sm:gap-3 sm:p-4 xl:grid-cols-4" role="group" aria-label="Places du parking">
            @for (place of places; track place.id) {
              <button class="group relative flex min-h-28 flex-col items-center justify-center gap-2 rounded-xl border p-3 text-center transition duration-200 hover:-translate-y-0.5 hover:shadow-lg disabled:cursor-not-allowed disabled:opacity-55 sm:min-h-32" [class]="tileClass(place)" [disabled]="place.statut === 'HORS_SERVICE' || availability.get(place.id) === false" type="button" [attr.aria-pressed]="selectedPlaceId === place.id" [attr.aria-label]="'Place ' + place.numero + ' : ' + placeState(place)" (click)="selectPlace(place)">
                <span class="grid size-10 place-items-center rounded-lg border border-current/20 text-[0.58rem] font-black tracking-widest opacity-80">P</span><strong class="text-lg font-bold tracking-tight">{{ place.numero }}</strong><span class="flex items-center gap-1.5 text-[0.67rem] font-semibold"><i class="size-1.5 rounded-full bg-current"></i>{{ placeState(place) }}</span>
              </button>
            }
          </div>
          <ul class="m-0 flex flex-wrap gap-x-5 gap-y-2 border-t border-white/10 pt-4 text-xs text-slate-300" aria-label="Légende"><li class="flex items-center gap-2"><i class="size-2.5 rounded-full bg-[#c5f277]"></i>Disponible</li><li class="flex items-center gap-2"><i class="size-2.5 rounded-full bg-[#6bb5ff]"></i>Sélectionnée</li><li class="flex items-center gap-2"><i class="size-2.5 rounded-full bg-[#fb7185]"></i>Indisponible</li><li class="flex items-center gap-2"><i class="size-2.5 rounded-full bg-slate-500"></i>À vérifier</li></ul>
        </section>

        <section #bookingPanel class="booking-panel flex min-w-0 flex-col rounded-[1.5rem] border border-slate-200 bg-[#fcfdff] p-5 shadow-lg shadow-slate-900/[0.04] sm:p-6" aria-labelledby="booking-title">
          <h2 #bookingTitle class="mb-4 mt-0 shrink-0 text-xl font-bold tracking-tight text-[#101d2c]" id="booking-title" tabindex="-1">Quand souhaitez-vous venir ?</h2>
          <form class="flex min-h-0 flex-col gap-4" (ngSubmit)="book()">
            <div class="booking-fields -m-1 grid gap-4 p-1">
              <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11.5rem),1fr))] gap-3">
                <label class="m-0 grid min-w-0 gap-1.5 text-sm font-semibold text-[#263649]">Début prévu<input class="mt-0 h-11 min-w-0 rounded-lg border border-[#d6dee8] bg-white px-2 text-sm font-normal text-[#101d2c] focus:border-[#527097] focus:outline-none focus:ring-4 focus:ring-[#527097]/10" type="datetime-local" name="start" required [ngModel]="startLocal" (ngModelChange)="startLocal = $event; onDatesChanged()"></label>
                <label class="m-0 grid min-w-0 gap-1.5 text-sm font-semibold text-[#263649]">Fin prévue<input class="mt-0 h-11 min-w-0 rounded-lg border border-[#d6dee8] bg-white px-2 text-sm font-normal text-[#101d2c] focus:border-[#527097] focus:outline-none focus:ring-4 focus:ring-[#527097]/10" type="datetime-local" name="end" required [ngModel]="endLocal" (ngModelChange)="endLocal = $event; onDatesChanged()"></label>
              </div>
              <fieldset class="m-0 grid min-w-0 gap-2 border-0 p-0"><legend class="mb-1 text-xs font-bold tracking-wide text-[#527097]">DURÉE RAPIDE</legend><div class="grid grid-cols-4 gap-2">@for (hours of [1, 2, 3, 4]; track hours) { <button class="min-h-9 rounded-lg border border-[#d6dee8] bg-white text-xs font-semibold text-[#263649] transition hover:border-[#101d2c] hover:bg-[#f1f5f8]" type="button" (click)="setDuration(hours)">{{ hours }} h</button> }</div></fieldset>
              <div class="relative">
                <label id="vehicle-label" for="vehicle-type" class="m-0 text-sm font-semibold text-[#263649]">Type de véhicule</label>
                <div class="relative">
                  <input id="vehicle-type" class="h-11 rounded-lg border border-[#d6dee8] bg-white px-3 pr-10 text-sm font-normal text-[#101d2c] placeholder:text-slate-600 focus:border-[#527097] focus:outline-none focus:ring-4 focus:ring-[#527097]/10"
                    type="text" role="combobox" autocomplete="off" spellcheck="false" placeholder="Rechercher un type"
                    aria-autocomplete="list" [attr.aria-expanded]="vehicleOpen" [attr.aria-controls]="vehicleOpen ? 'vehicle-options' : null"
                    [attr.aria-activedescendant]="vehicleOpen && activeVehicle ? 'vehicle-' + activeVehicle : null"
                    [value]="vehicleQuery ?? vehicleLabels[vehicleType]"
                    (focus)="openVehicleList($event)" (click)="openVehicleList($event)" (blur)="closeVehicleList()"
                    (input)="searchVehicles($any($event.target).value)" (keydown)="onVehicleKeydown($event)">
                  <svg class="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-slate-600" aria-hidden="true" viewBox="0 0 16 16" fill="none"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </div>
                @if (vehicleOpen) {
                  <div class="booking-vehicle-options inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-lg border border-[#b9c8d8] bg-white shadow-md">
                    <ul id="vehicle-options" role="listbox" aria-labelledby="vehicle-label" class="m-0 list-none p-1" [hidden]="!vehicleMatches.length">
                      @for (type of vehicleMatches; track type) {
                        <li role="option" [id]="'vehicle-' + type" [attr.aria-selected]="type === (activeVehicle ?? vehicleType)"
                          class="flex min-h-11 cursor-pointer items-center rounded-md px-3 text-sm text-[#263649] hover:bg-[#eef4f8]"
                          [class]="type === (activeVehicle ?? vehicleType) ? 'bg-[#eef4f8] font-semibold' : ''"
                          (pointerdown)="$event.preventDefault()" (click)="chooseVehicle(type)">{{ vehicleLabels[type] }}</li>
                      }
                    </ul>
                    @if (!vehicleMatches.length) {
                      <p class="m-0 px-3 py-3 text-sm text-slate-600" role="status">Aucun type trouvé.</p>
                    }
                  </div>
                }
              </div>
              <p class="m-0 border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">Le créneau est payé à la réservation. L’annulation ne donne pas lieu à un remboursement. Seul le temps supplémentaire est facturé au départ.</p>
            </div>
            <div class="grid shrink-0 gap-2">
              <div class="grid grid-cols-2 items-start gap-3 rounded-xl bg-[#eef4f8] px-4 py-3">
                <div><span class="block text-xs text-slate-600">Place sélectionnée</span><strong class="block break-words text-base text-[#101d2c]">{{ selectedPlace?.numero || '—' }}</strong></div>
                <div class="border-l border-[#d6dee8] pl-3"><span class="block text-xs text-slate-600">Montant estimé</span><strong class="block break-words text-base text-[#101d2c]">{{ quoteAmount || '—' }}</strong></div>
              </div>
              <div>
                <p class="m-0 min-h-5 text-xs text-slate-600" role="status">{{ quoteMessage }}</p>
                @if (quoteError) {
                  <button class="button-secondary mt-2 min-h-9 rounded-lg border border-[#cbd5df] px-3 py-1.5 text-xs font-semibold" type="button" (click)="scheduleQuote()">Réessayer</button>
                }
              </div>
              <button class="min-h-11 rounded-lg bg-[#c5f277] px-4 py-2.5 text-sm font-bold text-[#101d2c] transition hover:bg-[#d2fa8d] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600" type="submit" [disabled]="!canBook">{{ booking ? 'Réservation…' : 'Confirmer la réservation' }}</button>
            </div>
          </form>
        </section>
      </div>
    </main>
  `
})
export class DriverReserveComponent implements OnInit, OnDestroy {
  places: Place[] = [];
  availability = new Map<string, boolean>();
  selectedPlaceId = '';
  startLocal = defaultStart();
  endLocal = toLocalIsoString(new Date(new Date(this.startLocal).getTime() + 7_200_000));
  readonly vehicleLabels = VEHICLE_TYPE;
  vehicleType: VehicleType = 'VOITURE';
  vehicleQuery: string | null = null;
  vehicleOpen = false;
  activeVehicleIndex = -1;
  placesMessage = 'Chargement des places…';
  placesError = '';
  quoteMessage = 'Sélectionnez une place pour obtenir le prix.';
  quoteAmount = '';
  quoteError = false;
  placesLoading = true;
  estimating = false;
  booking = false;
  private availabilityTimer?: ReturnType<typeof setTimeout>;
  private quoteTimer?: ReturnType<typeof setTimeout>;
  private mapRevision = 0;
  private quoteRevision = 0;
  private quotedFingerprint = '';
  private destroyed = false;

  get selectedPlace(): Place | undefined { return this.places.find(place => place.id === this.selectedPlaceId); }
  get canBook(): boolean {
    return !this.booking && !this.estimating && this.vehicleQuery === null
      && this.selectedPlace?.statut !== 'HORS_SERVICE' && this.availability.get(this.selectedPlaceId) !== false
      && this.quotedFingerprint !== '' && this.quotedFingerprint === this.fingerprint();
  }

  get vehicleMatches(): VehicleType[] {
    const query = (this.vehicleQuery ?? '').trim().toLowerCase().replaceAll('-', ' ');
    return vehicleTypes.filter(type => type.toLowerCase().includes(query)
      || this.vehicleLabels[type].toLowerCase().replaceAll('-', ' ').includes(query));
  }
  get activeVehicle(): VehicleType | undefined { return this.vehicleMatches[this.activeVehicleIndex]; }

  ngOnInit(): void { void this.loadPlaces(); }
  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.availabilityTimer);
    this.mapRevision++;
    this.clearQuote();
  }

  tileClass(place: Place): string {
    if (place.statut === 'HORS_SERVICE' || this.availability.get(place.id) === false) return 'border-[#59616b] bg-[repeating-linear-gradient(135deg,#303b47_0px,#303b47_8px,#26313c_8px,#26313c_16px)] text-slate-300';
    if (place.id === this.selectedPlaceId) return 'border-[#6bb5ff] bg-[#6bb5ff] text-[#101d2c] shadow-lg shadow-[#6bb5ff]/20';
    if (this.availability.get(place.id) === true) return 'border-[#647b63] bg-[#263b37] text-[#d2fa8d] hover:border-[#c5f277]';
    return 'border-[#465363] bg-[#202e3d] text-slate-200 hover:border-[#8ea0b2]';
  }
  placeState(place: Place): string {
    if (place.statut === 'HORS_SERVICE') return 'Hors service';
    const available = this.availability.get(place.id);
    if (available === false) return 'Indisponible';
    if (place.id === this.selectedPlaceId) return 'Sélectionnée';
    return available === true ? 'Disponible' : 'À vérifier';
  }
  selectPlace(place: Place): void {
    if (place.statut === 'HORS_SERVICE' || this.availability.get(place.id) === false) return;
    if (this.selectedPlaceId === place.id && (this.estimating || this.quotedFingerprint)) return;
    this.selectedPlaceId = place.id;
    this.scheduleQuote();
  }

  showBooking(panel: HTMLElement, title: HTMLHeadingElement): void {
    title.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  }

  openVehicleList(event: Event): void {
    if (this.vehicleOpen && event.type !== 'click') return;
    this.vehicleOpen = true;
    if (this.vehicleQuery === null) (event.target as HTMLInputElement).select();
  }
  closeVehicleList(): void {
    this.vehicleOpen = false;
    this.vehicleQuery = null;
    this.activeVehicleIndex = -1;
  }
  searchVehicles(query: string): void {
    this.vehicleOpen = true;
    this.vehicleQuery = query;
    this.activeVehicleIndex = -1;
  }
  chooseVehicle(type: VehicleType): void {
    const changed = this.vehicleType !== type;
    this.vehicleType = type;
    this.closeVehicleList();
    if (changed) this.scheduleQuote();
  }
  onVehicleKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.vehicleOpen = true;
      const last = this.vehicleMatches.length - 1;
      if (last < 0) return;
      this.activeVehicleIndex = event.key === 'ArrowDown'
        ? Math.min(this.activeVehicleIndex + 1, last)
        : this.activeVehicleIndex < 0 ? last : Math.max(this.activeVehicleIndex - 1, 0);
      const option = this.activeVehicle;
      requestAnimationFrame(() => document.getElementById('vehicle-' + option)?.scrollIntoView({ block: 'nearest' }));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!this.vehicleOpen) { this.vehicleOpen = true; return; }
      const matches = this.vehicleMatches;
      const type = this.activeVehicle ?? (this.vehicleQuery !== null && matches.length === 1 ? matches[0] : undefined);
      if (type) this.chooseVehicle(type);
    } else if (event.key === 'Escape' && this.vehicleOpen) {
      event.preventDefault();
      this.closeVehicleList();
    }
  }

  onDatesChanged(): void { this.scheduleAvailability(); this.scheduleQuote(); }
  setDuration(hours: number): void {
    const start = new Date(this.startLocal);
    if (Number.isNaN(start.getTime())) return;
    this.endLocal = toLocalIsoString(new Date(start.getTime() + hours * 3_600_000));
    this.onDatesChanged();
  }
  private clearQuote(): void {
    clearTimeout(this.quoteTimer);
    this.quoteRevision++;
    this.estimating = false;
    this.quotedFingerprint = '';
    this.quoteAmount = '';
    this.quoteMessage = '';
    this.quoteError = false;
  }
  formatMoney = formatMoney;

  private payloadOrNull(): BookingPayload | null {
    const start = new Date(this.startLocal);
    const end = new Date(this.endLocal);
    const now = new Date();
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start <= now || end <= start) return null;
    return { placeId: this.selectedPlaceId, typeVehicule: this.vehicleType, debutPrevu: start.toISOString(), finPrevue: end.toISOString() };
  }
  private fingerprint(): string { const payload = this.payloadOrNull(); return payload ? JSON.stringify(payload) : ''; }

  async loadPlaces(): Promise<void> {
    const revision = sessionRevision();
    this.placesLoading = true;
    this.placesError = '';
    this.placesMessage = 'Chargement des places…';
    this.clearQuote();
    try {
      const list = await api('/api/places');
      assertCurrentSession(revision);
      if (this.destroyed) return;
      if (!Array.isArray(list)) throw new Error('Format de places invalide.');
      this.places = list.map((place: Place) => ({ ...place, id: String(place.id) }));
      if (!this.selectedPlace) this.selectedPlaceId = '';
      this.onDatesChanged();
    } catch (error) {
      if (this.destroyed || !isCurrentSession(revision)) return;
      this.placesError = error instanceof Error ? error.message : 'Impossible de charger les places.';
      this.placesMessage = 'Impossible de charger les places.';
      this.clearQuote();
    } finally { if (!this.destroyed && isCurrentSession(revision)) this.placesLoading = false; }
  }

  private scheduleAvailability(): void {
    clearTimeout(this.availabilityTimer);
    const mapRevision = ++this.mapRevision;
    const session = sessionRevision();
    const dates = this.payloadOrNull();
    this.availability = new Map();
    if (!this.places.length) { this.placesMessage = 'Aucune place à afficher.'; return; }
    if (!dates) { this.placesMessage = 'Choisissez un créneau futur pour vérifier les places.'; return; }
    this.placesMessage = 'Vérification des disponibilités pour ce créneau…';
    this.availabilityTimer = setTimeout(async () => {
      const candidates = this.places.filter(place => place.statut !== 'HORS_SERVICE');
      for (let offset = 0; offset < candidates.length && mapRevision === this.mapRevision && isCurrentSession(session); offset += 6) {
        await Promise.all(candidates.slice(offset, offset + 6).map(async place => {
          try {
            const query = new URLSearchParams({ placeId: place.id, start: dates.debutPrevu, end: dates.finPrevue });
            const result = await api('/api/reservations/availability?' + query);
            if (mapRevision === this.mapRevision && isCurrentSession(session) && typeof result.available === 'boolean') this.availability.set(place.id, result.available);
          } catch { /* La vérification au moment du devis reste la référence. */ }
        }));
        if (mapRevision !== this.mapRevision || !isCurrentSession(session)) return;
      }
      if (mapRevision !== this.mapRevision || this.destroyed) return;
      const availableCount = [...this.availability.values()].filter(Boolean).length;
      this.placesMessage = this.availability.size === candidates.length
        ? `${availableCount} place${availableCount === 1 ? '' : 's'} disponible${availableCount === 1 ? '' : 's'} pour ce créneau.`
        : 'Disponibilité partielle. Les places non vérifiées seront validées au devis.';
    }, 200);
  }

  scheduleQuote(): void {
    this.clearQuote();
    const payload = this.payloadOrNull();
    if (!payload) { this.quoteMessage = 'Choisissez un créneau futur avec une fin après le début.'; return; }
    if (!this.selectedPlace) { this.quoteMessage = 'Sélectionnez une place pour obtenir le prix.'; return; }
    if (this.selectedPlace.statut === 'HORS_SERVICE' || this.availability.get(payload.placeId) === false) {
      this.quoteMessage = 'Cette place est indisponible sur ce créneau.';
      return;
    }
    this.estimating = true;
    this.quoteMessage = 'Calcul du devis…';
    const session = sessionRevision();
    const revision = this.quoteRevision;
    this.quoteTimer = setTimeout(() => void this.estimate(payload, revision, session), 250);
  }

  private async estimate(payload: BookingPayload, revision: number, session: number): Promise<void> {
    const isCurrent = () => !this.destroyed && revision === this.quoteRevision && isCurrentSession(session);
    if (!isCurrent()) return;
    try {
      const availabilityQuery = new URLSearchParams({ placeId: payload.placeId, start: payload.debutPrevu, end: payload.finPrevue });
      const check = await api('/api/reservations/availability?' + availabilityQuery);
      if (!isCurrent()) return;
      if (typeof check.available !== 'boolean') throw new Error('Impossible de vérifier la disponibilité de cette place.');
      this.availability.set(payload.placeId, check.available);
      if (!check.available) {
        this.quoteMessage = 'Cette place est indisponible sur ce créneau. Choisissez-en une autre.';
        return;
      }
      const quote = await api('/api/reservations/quote', { method: 'POST', body: payload });
      if (!isCurrent()) return;
      this.quoteAmount = formatMoney(quote.amount, quote.currency);
      this.quotedFingerprint = JSON.stringify(payload);
      this.quoteMessage = 'Le montant est vérifié à la confirmation.';
    } catch (error) {
      if (isCurrent()) {
        this.quoteMessage = error instanceof Error ? error.message : 'Impossible de calculer le devis.';
        this.quoteError = true;
      }
    } finally {
      if (isCurrent()) this.estimating = false;
    }
  }

  async book(): Promise<void> {
    if (this.booking) return;
    const payload = this.payloadOrNull();
    if (!payload || !this.canBook) { showErrorToast('Veuillez obtenir un devis actualisé pour cette sélection avant de confirmer.'); return; }
    const fingerprint = JSON.stringify(payload);
    if (!bookingAttempt || bookingAttempt.fingerprint !== fingerprint) bookingAttempt = { fingerprint, key: crypto.randomUUID() };
    const session = sessionRevision();
    this.booking = true;
    try {
      const reservation = await api('/api/reservations', { method: 'POST', body: payload, headers: { 'Idempotency-Key': bookingAttempt.key } });
      assertCurrentSession(session);
      bookingAttempt = null;
      this.clearQuote();
      showToast(`Réservation n°${reservation.id} confirmée avec succès. Paiement simulé enregistré.`, 'success');
      navigate(ROUTES.HISTORY);
    } catch (error) {
      if (isCurrentSession(session)) showErrorToast(error instanceof Error ? error.message : 'La réservation a échoué.');
    } finally { this.booking = false; }
  }
}
