import { bindRoute } from '../server.mjs'

const route = bindRoute('/api/version')

export default route
export { route as GET }
