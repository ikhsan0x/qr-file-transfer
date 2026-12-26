//! Decides whether a smaller file is worth the time it takes.

#[derive(Clone, Copy)]
pub struct Goal {
    /// Size of the file without this crate, usually with ordinary deflate.
    pub rival: usize,
    /// Most bytes that can be sent.
    pub limit: usize,
}

impl Goal {
    /// The file cannot be sent without packing, so time does not matter.
    pub fn is_must(self) -> bool {
        self.rival > self.limit
    }

    /// Compares the sizes `before` and `after`, of which PPMd makes `by_ppmd`.
    ///
    /// PPMd is the slow part. A byte that it produces takes the two devices about 2.5
    /// microseconds to pack and unpack. A byte on the screen takes 8, and more with a
    /// camera that misses codes. The sender's own check is not counted: it delays the
    /// first code by up to a few seconds, but nobody has to aim a camera yet.
    pub fn is_faster(before: usize, after: usize, by_ppmd: usize) -> bool {
        after + by_ppmd / 4 < before
    }

    /// Whether to go on, with sizes that are estimates.
    pub fn allows(self, size: usize, by_ppmd: usize) -> bool {
        if self.is_must() {
            size < self.limit + self.limit / 8
        } else {
            Self::is_faster(self.rival, size, by_ppmd)
        }
    }
}
