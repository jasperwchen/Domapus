"""Errors shared by the probe and the data pipeline."""


class PipelineError(RuntimeError):
    """Raised on any condition that should fail the workflow loudly."""
