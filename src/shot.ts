import { _ShotPropsInput, Config, IntegrationMethod } from "./_wasm";
import { Atmo, Wind } from "./conditions";
import { Ammo, Weapon } from "./munition";
import { InvalidArgumentError } from "./exceptions";
import { Angular, preferredUnits, UNew, unitTypeCoerce } from "./unit";

/**
 * Elevation and azimuth (radians) of a barrel pitched by `pitch` in a sight plane that is canted about the line of sight
 * (`_exact_direction` of py_ballisticcalc).
 *
 * In the frame of the line of sight (x forward, y up, z right) the barrel is `(cos r, sin r cos c, sin r sin c)`; the look angle `L`
 * then rotates that frame about z. Without a cant these are exactly `L + r` and `0`.
 */
function exactDirection(look: number, cantCos: number, cantSin: number, pitch: number): [number, number] {
    if (cantSin === 0.0) return [look + pitch, 0.0];
    const cosR = Math.cos(pitch);
    const sinR = Math.sin(pitch);
    const x = Math.cos(look) * cosR - Math.sin(look) * sinR * cantCos;
    const y = Math.sin(look) * cosR + Math.cos(look) * sinR * cantCos;
    const z = sinR * cantSin;
    return [Math.atan2(y, Math.hypot(x, z)), Math.atan2(z, x)];
}

/**
 * The pitch `r` in the canted sight plane whose barrel elevation is `elevation`: the inverse of {@link exactDirection}
 * (`_pitch_from_elevation`). `sin E = R sin(r + phi)`, `R = hypot(sin L, cos L cos c)`, `phi = atan2(sin L, cos L cos c)`, so only
 * `|E| <= asin(R)` is reachable.
 *
 * @throws InvalidArgumentError when `elevation` is not reachable
 */
function pitchFromElevation(look: number, cantCos: number, cantSin: number, elevation: number): number {
    if (cantSin === 0.0) return elevation - look;
    const a = Math.sin(look);
    const b = Math.cos(look) * cantCos;
    const bigR = Math.hypot(a, b);
    const ratio = bigR > 1e-12 ? Math.sin(elevation) / bigR : 2.0;
    if (Math.abs(ratio) > 1.0 + 1e-12) {
        const deg = (r: number) => (r * 180) / Math.PI;
        throw new InvalidArgumentError(
            `barrel elevation ${deg(elevation).toFixed(4)} deg is not reachable with this cant and look angle ` +
                `(|elevation| <= ${deg(Math.asin(Math.min(1.0, bigR))).toFixed(4)} deg)`
        );
    }
    return Math.asin(Math.max(-1.0, Math.min(1.0, ratio))) - Math.atan2(a, b);
}

/**
 * Represents the parameters required for calculating a shot's trajectory.
 *
 * @example
 * ```typescript
 * const shot = new Shot({
 *     ammo: new Ammo(...),
 *     atmo: Atmo.icao(),
 *     weapon: new Weapon(...),
 *     winds: [new Wind(...)],
 *     lookAngle: UNew.Degree(5),
 *     cantAngle: UNew.Degree(0),
 *     relativeAngle: UNew.Degree(1),
 *     azimuthDeg: 90,  // East
 *     latitudeDeg: 45  // 45° North
 * });
 * ```
 */
class Shot {
    /** Ammunition used for the shot */
    ammo: Ammo;

    /** Atmospheric conditions in effect during shot */
    atmo: Atmo;

    /** Weapon used for the shot */
    weapon: Weapon;

    /**
     * Angle of sight line relative to horizontal (slant angle).
     *
     * If `lookAngle != 0` then any target in sight crosshairs will be at a different altitude:
     * - Horizontal distance X to target = cos(lookAngle) * target_distance
     * - Vertical distance Y to target = sin(lookAngle) * target_distance
     */
    lookAngle: Angular;

    /**
     * Elevation adjustment (a.k.a. "hold") added to `weapon.zeroElevation`.
     */
    relativeAngle: Angular;

    /**
     * Tilt of gun from vertical.
     *
     * If `weapon.sightHeight != 0` then this shifts any barrel elevation
     * from the vertical plane into the horizontal plane (as `barrelAzimuth`) by `sin(cantAngle)`.
     */
    cantAngle: Angular;

    protected _winds?: Wind[];
    protected _coriolis: {
        azimuthDeg?: number;
        latitudeDeg?: number;
    };

    /**
     * Creates an instance of the Shot class.
     *
     * @param options - The parameters for initializing the shot data
     * @param options.ammo - The ammunition used for the shot
     * @param options.weapon - The weapon used for the shot (default: a default `Weapon`)
     * @param options.atmo - Atmospheric conditions affecting the shot (defaults to ICAO standard)
     * @param options.winds - List of wind conditions affecting the shot
     * @param options.lookAngle - Angle of sight line relative to horizontal.
     *        If `lookAngle != 0` then target in crosshairs will be at different altitude:
     *        - Horizontal distance X = cos(lookAngle) * target_distance
     *        - Vertical distance Y = sin(lookAngle) * target_distance
     * @param options.relativeAngle - Elevation adjustment ("hold") added to `weapon.zeroElevation`
     * @param options.cantAngle - Tilt of gun from vertical. Shifts barrel elevation
     *        from vertical plane into horizontal plane by `sin(cantAngle)`
     * @param options.coriolis - Coriolis azimuth and latitude
     * @param options.coriolis.azimuthDeg - Azimuth of shooting direction in degrees [0, 360). Optional, for Coriolis effects.
     *        Geographic bearing: 0 = North, 90 = East, 180 = South, 270 = West
     * @param options.coriolis.latitudeDeg - Latitude of shooting location in degrees [-90, 90]. Optional, for Coriolis effects
     *
     * @example
     * ```typescript
     * const shot = new Shot({
     *     ammo: new Ammo(...),
     *     weapon: new Weapon(...),
     *     lookAngle: UNew.Degree(5),
     *     azimuthDeg: 90,
     *     latitudeDeg: 45
     * });
     * ```
     */
    constructor({
        weapon,
        ammo,
        lookAngle = undefined,
        relativeAngle = undefined,
        cantAngle = undefined,
        atmo = undefined,
        winds = undefined,
        coriolis = undefined,
    }: {
        ammo: Ammo;
        atmo?: Atmo;
        weapon?: Weapon;
        winds?: Wind[];
        lookAngle?: number | Angular;
        relativeAngle?: number | Angular;
        cantAngle?: number | Angular;
        coriolis?: {
            azimuthDeg?: number;
            latitudeDeg?: number;
        };
    }) {
        this.lookAngle = unitTypeCoerce(lookAngle ?? 0, Angular, preferredUnits.angular);
        this.relativeAngle = unitTypeCoerce(relativeAngle ?? 0, Angular, preferredUnits.angular);
        this.cantAngle = unitTypeCoerce(cantAngle ?? 0, Angular, preferredUnits.angular);
        this.weapon = weapon ?? new Weapon();
        this.ammo = ammo;
        this.atmo = atmo ?? Atmo.icao();
        this.winds = winds;
        this._coriolis = coriolis ?? {};
    }

    /**
     * Azimuth of the shooting direction in degrees [0, 360).
     *
     * Should be *geographic* bearing where 0 = North, 90 = East, 180 = South, 270 = West.
     * Difference from *magnetic* bearing is usually negligible.
     * Optional, used for Coriolis effects.
     */
    get azimuthDeg(): number | undefined {
        return this._coriolis?.azimuthDeg;
    }

    set azimuthDeg(value: number | undefined) {
        if (value !== undefined && (value < 0.0 || value >= 360.0)) {
            throw new Error("Azimuth must be in range [0, 360).");
        }
        this._coriolis.azimuthDeg = value;
    }

    /**
     * Latitude of the shooting location in degrees [-90, 90].
     *
     * Optional, used for Coriolis effects.
     */
    get latitudeDeg(): number | undefined {
        return this._coriolis.latitudeDeg;
    }

    set latitudeDeg(value: number | undefined) {
        if (value !== undefined && (value < -90.0 || value > 90.0)) {
            throw new Error("Latitude must be in range [-90, 90].");
        }
        this._coriolis.latitudeDeg = value;
    }

    /**
     * Sets wind conditions affecting the shot.
     * Winds will be automatically sorted by `untilDistance` when retrieved.
     */
    set winds(winds: Wind[] | undefined) {
        this._winds = winds;
    }

    /**
     * Gets wind conditions sorted by `untilDistance`.
     *
     * @returns Array of Wind instances sorted by until_distance, or empty array if none set
     */
    get winds(): Wind[] {
        return (this._winds ?? [])
            .slice()
            .sort((a, b) => a.untilDistance.rawValue - b.untilDistance.rawValue);
    }

    /** The exact (elevation, azimuth) of the barrel in radians, see {@link barrelElevation}. */
    private barrelDirection(): [number, number] {
        const cant = this.cantAngle.rad;
        return exactDirection(
            this.lookAngle.rad,
            Math.cos(cant),
            Math.sin(cant),
            this.weapon.zeroElevation.rad + this.relativeAngle.rad
        );
    }

    /**
     * The pitch `r` (`weapon.zeroElevation + relativeAngle`) at which the barrel has the total elevation `elevation`
     * (`_pitch_for_elevation`).
     *
     * @throws InvalidArgumentError if no pitch in the canted sight plane reaches that elevation
     */
    pitchForElevation(elevation: Angular): Angular {
        const cant = this.cantAngle.rad;
        return UNew.Radian(pitchFromElevation(this.lookAngle.rad, Math.cos(cant), Math.sin(cant), elevation.rad));
    }

    /**
     * Throws for a cant of +/-90 degrees (`|cos| < 1e-9`), for which no zero can be stored (`_check_cant`).
     *
     * @throws InvalidArgumentError
     */
    checkCant(): void {
        if (Math.abs(Math.cos(this.cantAngle.rad)) < 1e-9) {
            throw new InvalidArgumentError(
                "cos(cant_angle) is zero (cant of 90 degrees): the sight plane is horizontal, no zero can be set"
            );
        }
    }

    /**
     * The horizontal angle of the barrel from the vertical plane of the line of sight (0 without a cant).
     *
     * See {@link barrelElevation} for the exact model.
     */
    get barrelAzimuth(): Angular {
        return UNew.Radian(this.barrelDirection()[1]);
    }

    /**
     * The total barrel elevation (in the vertical plane) from horizontal.
     *
     * The barrel is pitched by `r = weapon.zeroElevation + relativeAngle` in the sight plane, which is rotated about the line of sight by
     * the cant. In the frame of the line of sight (x forward, y up, z right) it points along `(cos r, sin r cos(cant), sin r sin(cant))`;
     * with the look angle `L` the elevation is `atan2(y, hypot(x, z))` with `x = cos L cos r - sin L sin r cos(cant)`,
     * `y = sin L cos r + cos L sin r cos(cant)` and `z = sin r sin(cant)`. Without a cant this is exactly `lookAngle + r`.
     * With a cant not every elevation is reachable: `|elevation| <= asin(R)`, `R = hypot(sin L, cos L cos(cant))`.
     */
    get barrelElevation(): Angular {
        return UNew.Radian(this.barrelDirection()[0]);
    }

    /**
     * Sets the barrel elevation by adjusting `relativeAngle` (the inverse of the getter). This does not change `weapon.zeroElevation`.
     *
     * @param value - The desired barrel elevation in the vertical plane from horizontal
     * @throws InvalidArgumentError if the elevation is not reachable with this cant and look angle (`|value| > asin(R)`)
     */
    set barrelElevation(value: Angular | number) {
        const elevation = unitTypeCoerce(value, Angular, preferredUnits.angular);
        this.relativeAngle = UNew.Radian(this.pitchForElevation(elevation).rad - this.weapon.zeroElevation.rad);
    }

    /**
     * Synonym for `lookAngle`.
     *
     * @returns Angle of sight line relative to horizontal
     */
    get slantAngle(): Angular {
        return this.lookAngle;
    }

    set slantAngle(value: Angular | number) {
        this.lookAngle = unitTypeCoerce(value, Angular, preferredUnits.angular);
    }

    /**
     * Converts Shot instance to WASM-compatible input format.
     *
     * Serializes all shot parameters into the format required by the WASM ballistic calculator.
     * Includes ballistic coefficient, angles, atmospheric conditions, winds, and calculation config.
     *
     * @param method - Integration method to use (RK4, EULER, VELOCITY_VERLET, CASH_KARP, DOPRI or TSITOURAS)
     * @param config - Optional partial configuration to override defaults
     * @returns WASM-compatible shot properties object
     *
     * @example
     * ```typescript
     * const wasmInput = shot.toWasmShotPropsInput(IntegrationMethod.RK4, {
     *     maxIterations: 50,
     *     minimumVelocity: 100.0
     * });
     * ```
     */
    toWasmShotProps(method: IntegrationMethod, config: Config): _ShotPropsInput {
        const muzzle_velocity_fps = this.ammo.getVelocityForTemp(this.atmo.powderTemp).fps;

        return {
            // Ballistic properties
            ...this.ammo.toWasmAmmoInput(),

            // Velocity (adjusted for powder temperature)
            muzzle_velocity_fps: muzzle_velocity_fps,

            // Angles
            look_angle_rad: this.lookAngle.rad,
            barrel_elevation_rad: this.barrelElevation.rad,
            barrel_azimuth_rad: this.barrelAzimuth.rad,
            cant_angle_rad: this.cantAngle.rad,

            // Weapon properties
            ...this.weapon.toWasmWeaponInput(),

            // Raw atmosphere — C++ builds BCLIBC_Atmosphere via from_conditions()
            altitude_ft: this.atmo.altitude.foot,
            temp_c: this.atmo._t0,
            pressure_hpa: this.atmo._p0, // 0 for Vacuum
            humidity: this.atmo.humidity,
            winds: this.winds.map((wind) => wind.toWasmWind()),

            // Raw Coriolis inputs — C++ builds BCLIBC_Coriolis via from_lat_az()
            latitude_deg: this.latitudeDeg ?? Number.NaN,
            azimuth_deg: this.azimuthDeg ?? Number.NaN,

            // Calculation options
            method: method,
            config: config,
        };
    }
}

export { Shot };
