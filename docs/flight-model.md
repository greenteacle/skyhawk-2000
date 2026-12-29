# Skyhawk Flight Model Notes

## Scope

The browser simulator uses a custom fixed-step JavaScript flight model. This is a game-oriented approximation inspired by public flight-dynamics references; it is not a certified simulator and does not claim to reproduce classified Su-33 aerodynamic data.

## Public baseline used

The aircraft mass, reference wing area, mean chord, span, length, and twin-engine thrust values are approximate public Su-33-class baseline values. They are deliberately treated as tuning parameters. The inertia tensor is estimated from a coarse mass-distribution box and must be replaced if reliable mass-property data becomes available.

## Current model

- ISA troposphere / lower-stratosphere density, pressure, temperature, and speed of sound.
- Dynamic pressure drives aerodynamic forces and moments.
- Lift curve rises with angle of attack, reaches a capped peak, then decays continuously after critical AoA.
- Parasite, induced, transonic/wave, sideslip, landing-gear, flap, and airbrake drag.
- Engine spool inertia, altitude lapse, and Mach ram-recovery approximation.
- Smoothed elevator, aileron, and rudder commands.
- Body-axis pitch/yaw/roll moments use nondimensional stability/control derivatives and dynamic pressure.
- Approximate rigid-body inertias and Euler gyroscopic cross-coupling.
- Quaternion attitude integration remains separate from Three.js rendering.
- Instructor mode modifies pilot commands; it does not replace the underlying force/moment model.

## Stall and control protection

The stall state uses hysteresis to prevent rapid on/off flicker near the threshold. Baseline entry thresholds are 30° AoA in EASY and 25° in SIM, with a 4° exit hysteresis and a flap-deployment bonus. These values are centralized in `STALL_CONFIG` in `assets/physics.js` and are simulator tuning parameters, not aircraft-specific measured limits.

AoA is computed over the full angular range with `atan2`, with a low-speed fade because angle of attack is not meaningful as airspeed approaches zero. Reverse-flow lift fades toward zero near 180°. EASY applies turn/pitch protection and an active recovery command; SIM reduces commands that worsen AoA while preserving stronger pitch authority in the recovery direction.

## Aircraft inertia baseline

The current estimated inertia tensor is pitch **285,000**, yaw **380,000**, and roll **75,000** (model units). These estimates are not verified Su-33 mass-property data.

## Coordinate convention

The aircraft model follows Three.js right-handed coordinates:
- Local `+Z` is forward (nose).
- Local `+Y` is up (canopy).
- Local `+X` is left (port wing, red navigation light).

The rotational state `angVel` is stored in local/body axes:
- X angular rate: pitch (positive rotates the nose down).
- Y angular rate: yaw (positive rotates the nose left).
- Z angular rate: roll (positive rolls right).

Landing-gear damper velocities transform `angVel` into world space before computing the lever-arm cross product `ω_world × r_world`.

## Validation still required

Before calling this a high-fidelity Su-33 model, calibrate against trustworthy aircraft-specific data and repeatable reference manoeuvres. Required browser tests before calibration:
1. Reset during an active stall: verify the respawn has no residual stall drag or recovery bias.
2. EASY hard turn at 200–350 kt: verify AoA protection prevents an unintended stall and throttle response remains normal.
3. Tail-slide and inverted attitudes: inspect AoA continuity through ±90° and ±180°, and verify reverse-flow lift fades.
4. SIM deep-stall recovery above 35° AoA: command nose-down recovery and verify stall state exits below the hysteresis threshold without flicker.
5. Flap deployment and EASY/SIM switching during a turn: verify the flap margin changes smoothly and no stale stall state or attitude jump occurs.

Required model calibration tests include:
- Trimmed level flight across several speeds and altitudes.
- Takeoff and landing distance / rotation speed.
- Steady coordinated turns and load-factor response.
- Loop entry, vertical energy loss, recovery, and stall boundary.
- Aileron roll rate versus dynamic pressure.
- Sideslip / rudder coordination.
- Stall entry, post-stall departure, and recovery.
- Engine acceleration, climb, and top-speed envelope.

Do not tune these tests by changing a single global sensitivity value. Record airspeed, altitude, AoA, sideslip, load factor, angular rates, and control deflections.

## References

- JSBSim project: https://github.com/JSBSim-Team/jsbsim
- JSBSim equations of motion: https://jsbsim-team.github.io/jsbsim-reference-manual/formulation/equations-of-motion/
- FAA Pilot's Handbook of Aeronautical Knowledge, Chapter 5 (aerodynamics, lift/drag, AoA and stall): https://www.faa.gov/regulations_policies/handbooks_manuals/aviation/phak
- FAA Pilot's Handbook stall discussion: https://www.faa.gov/sites/faa.gov/files/pilot_handbook_1.pdf#page=124
- NASA technical report with aircraft equations of motion: https://ntrs.nasa.gov/api/citations/20250007059/downloads/CR-20250007059.pdf

JSBSim is the reference architecture for a future higher-fidelity engine integration. The current implementation does not embed JSBSim or claim numerical equivalence with it.
